import type { Metadata } from "next";
import { Orbitron, VT323 } from "next/font/google";
import "./globals.css";

const orbitron = Orbitron({ variable: "--font-display", subsets: ["latin"] });
const vt323 = VT323({ variable: "--font-mono", weight: "400", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Paper to Board",
  description: "Turn research papers into whiteboard explainer videos",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${orbitron.variable} ${vt323.variable}`}>
      <body>{children}</body>
    </html>
  );
}
