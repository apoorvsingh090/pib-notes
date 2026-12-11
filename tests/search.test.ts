import { describe, it, expect, beforeAll } from "vitest";
import {
  openDb,
  ensureSchema,
  searchPassages,
  buildMatch,
  stats,
  listMinistries,
  getRelease,
  type Client,
} from "@/lib/db";

const URL_FOR = (prid: number) => `https://pib.gov.in/PressReleasePage.aspx?PRID=${prid}`;

/** Tiny fixture archive: 3 releases, searchable passages, meta + ministries. */
async function fixture(): Promise<Client> {
  const db = openDb(":memory:");
  await ensureSchema(db);
  const releases: [number, string, string, string, string, number][] = [
    [2296281, "National Green Hydrogen Mission", "Ministry of New and Renewable Energy", "New Delhi", "2026-08-15", 2000],
    [2111681, "Cabinet approves semiconductor ecosystem", "Ministry of Electronics and Information Technology", "New Delhi", "2025-03-10", 1800],
    [2000001, "Ayushman Bharat health insurance expansion", "Ministry of Health and Family Welfare", "New Delhi", "2024-06-01", 1500],
  ];
  for (const [prid, title, ministry, city, date, words] of releases) {
    await db.execute({
      sql: "INSERT INTO releases VALUES (?,?,?,?,?,?,?,?)",
      args: [prid, title, "", ministry, city, date, words, URL_FOR(prid)],
    });
  }
  const passages: [number, number, number, string][] = [
    // pid, prid, ord, text
    [1, 2296281, 0, "The National Green Hydrogen Mission aims to make India a global hub for green hydrogen production, with renewable energy capacity additions and electrolyser manufacturing at scale."],
    [2, 2296281, 1, "Under the mission, incentives support green hydrogen production capacity and renewable energy parks across states."],
    [3, 2296281, 2, "The mission targets exports of green hydrogen and its derivatives, positioning India in the emerging global hydrogen economy."],
    [4, 2111681, 0, "The Union Cabinet approved the semiconductor ecosystem programme to strengthen chip design and fabrication, alongside electronics manufacturing incentives."],
    [5, 2000001, 0, "Ayushman Bharat health insurance covers hospitalisation expenses for poor families under PM-JAY, expanding Ayushman card coverage."],
    [6, 2000001, 1, "The Ayushman Bharat health insurance scheme provides cashless treatment benefits at empanelled hospitals for eligible households."],
    [7, 2000001, 2, "Health insurance under Ayushman Bharat includes secondary and tertiary care hospitalisation nationwide."],
  ];
  const relByPrid = new Map(releases.map((r) => [r[0], r]));
  for (const [pid, prid, ord, text] of passages) {
    const rel = relByPrid.get(prid)!;
    await db.execute({
      sql: "INSERT INTO passages VALUES (?,?,?,?)",
      args: [pid, prid, ord, text],
    });
    await db.execute({
      sql: "INSERT INTO passages_fts (rowid, text, title, ministry) VALUES (?,?,?,?)",
      args: [pid, text, rel[1], rel[2]],
    });
  }
  await db.execute({
    sql: "INSERT INTO ministries VALUES (?,?)",
    args: ["Ministry of New and Renewable Energy", 1],
  });
  await db.execute({
    sql: "INSERT INTO ministries VALUES (?,?)",
    args: ["Ministry of Electronics and Information Technology", 1],
  });
  await db.execute({
    sql: "INSERT INTO ministries VALUES (?,?)",
    args: ["Ministry of Health and Family Welfare", 1],
  });
  const meta: Record<string, string> = {
    releases: "3",
    passages: String(passages.length),
    words: "5300",
    ministries: "3",
    earliest: "2024-06-01",
    latest: "2026-08-15",
  };
  for (const [k, v] of Object.entries(meta)) {
    await db.execute({ sql: "INSERT INTO meta VALUES (?,?)", args: [k, v] });
  }
  return db;
}

describe("buildMatch", () => {
  it("drops filler words and adds prefix matching", () => {
    const m = buildMatch("What are the key features of the National Green Hydrogen Mission?");
    expect(m).toContain("national*");
    expect(m).toContain("hydrogen*");
    expect(m).not.toContain("what*");
    expect(m).not.toContain("the*");
  });

  it("expands UPSC abbreviations", () => {
    const m = buildMatch("MSP for kharif crops");
    expect(m).toContain("minimum*");
    expect(m).toContain("support*");
    expect(m).toContain("price*");
    expect(m).toContain("msp*");
  });

  it("is FTS5-safe (no unbalanced quotes)", () => {
    const m = buildMatch('the "GST" council meeting');
    expect(m).not.toContain('"');
  });

  it("returns empty for pure filler", () => {
    expect(buildMatch("what is the key about")).toBe("");
  });
});

describe("corpus (fixture)", () => {
  let conn: Client;
  beforeAll(async () => {
    conn = await fixture();
  });

  it("reads stats from the meta table", async () => {
    const s = await stats(conn);
    expect(s.releases).toBe(3);
    expect(s.passages).toBe(7);
    expect(s.ministries).toBe(3);
    expect(s.words).toBe(5300);
    expect(s.earliest).toBe("2024-06-01");
    expect(s.latest).toBe("2026-08-15");
  });

  it("has a ministry table consistent with the release count", async () => {
    const ms = await listMinistries(conn);
    const s = await stats(conn);
    const total = ms.reduce((a, m) => a + m.n, 0);
    expect(total).toBe(s.releases);
    expect(ms.length).toBe(s.ministries);
  });
});

describe("searchPassages", () => {
  let conn: Client;
  beforeAll(async () => {
    conn = await fixture();
  });

  it("finds green hydrogen passages with full citation metadata", async () => {
    const hits = await searchPassages(conn, "National Green Hydrogen Mission", { limit: 12 });
    expect(hits.length).toBeGreaterThan(0);
    for (const h of hits) {
      expect(h.prid).toBeGreaterThan(1000000);
      expect(h.title).toBeTruthy();
      expect(h.ministry).toBeTruthy();
      expect(h.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(h.url).toContain("pib.gov.in/PressReleasePage.aspx?PRID=");
      expect(h.text.length).toBeGreaterThan(40);
    }
  });

  it("dedupes to at most 2 passages per release", async () => {
    const hits = await searchPassages(conn, "Ayushman Bharat health insurance", { limit: 40 });
    const per = new Map<number, number>();
    for (const h of hits) per.set(h.prid, (per.get(h.prid) || 0) + 1);
    for (const n of per.values()) expect(n).toBeLessThanOrEqual(2);
  });

  it("respects the ministry filter", async () => {
    const all = await searchPassages(conn, "renewable energy solar", { limit: 20 });
    if (all.length) {
      const m = all[0].ministry;
      const filtered = await searchPassages(conn, "renewable energy solar", { ministry: m, limit: 20 });
      expect(filtered.length).toBeGreaterThan(0);
      for (const h of filtered) expect(h.ministry).toBe(m);
    }
  });

  it("respects date window filters", async () => {
    const hits = await searchPassages(conn, "cabinet approved", {
      from: "2026-01-01",
      to: "2026-06-30",
      limit: 20,
    });
    for (const h of hits) {
      expect(h.date >= "2026-01-01").toBe(true);
      expect(h.date <= "2026-06-30").toBe(true);
    }
  });
});

describe("getRelease", () => {
  let conn: Client;
  beforeAll(async () => {
    conn = await fixture();
  });

  it("returns full passages in order", async () => {
    const hits = await searchPassages(conn, "mission", { limit: 1 });
    if (!hits.length) return;
    const rec = (await getRelease(conn, hits[0].prid))!;
    expect(rec.prid).toBe(hits[0].prid);
    expect(rec.passages.length).toBeGreaterThan(0);
    expect(rec.passages[0].ord).toBe(0);
    expect(rec.url).toContain(String(rec.prid));
  });

  it("returns null for unknown prid", async () => {
    expect(await getRelease(conn, 999999999)).toBeNull();
  });
});
