import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Toaster } from "@/components/ui/sonner";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Yaadro Kitchen POS | UAE",
  description: "Restaurant Point of Sale for UAE — AED billing, VAT invoices, KOT & daily reports",
  applicationName: "Yaadro POS",
  authors: [{ name: "Codeteak", url: "https://codeteak.com" }],
  icons: {
    icon: [{ url: "/yaadro-icon.png", type: "image/png" }],
    apple: [{ url: "/yaadro-icon.png", type: "image/png" }],
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className={`${geistSans.variable} ${geistMono.variable} antialiased min-h-dvh bg-background`}>
        {children}
        <Toaster richColors position="top-center" />
      </body>
    </html>
  );
}
