import type { Metadata } from "next";
import "./globals.css";
import Shell from "@/components/Shell";

export const metadata: Metadata = {
  title: "PIB Notes — UPSC current affairs, cited to the press release",
  description:
    "Every English PIB press release of the last three years, indexed. Ask a UPSC question, get exam-ready notes with citations to the exact Government of India release.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
