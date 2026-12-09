import { Toaster } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import "@fontsource-variable/inter";
import "@fontsource-variable/manrope";
import type { Metadata, Viewport } from "next";
import { Geist } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";
import { QueryProvider } from "./query-provider";
import { themeClassName } from "./theme";

const geist = Geist({ subsets: ["latin"], variable: "--font-sans" });

export const metadata: Metadata = {
  title: "Chatly",
  description: "Chat one-to-one with the people who matter on Chatly.",
};

export const viewport: Viewport = { themeColor: "#25D366", viewportFit: "cover" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={cn("font-sans", geist.variable)}>
      <body className={themeClassName}>
        <QueryProvider>
          <div className="screen relative flex w-full flex-col overflow-hidden">
            {children}
          </div>
        </QueryProvider>
        <Toaster />
      </body>
    </html>
  );
}
