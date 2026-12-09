import { Toaster } from "@/components/ui/sonner";
import type { Metadata, Viewport } from "next";
import { Fredoka } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";
import { QueryProvider } from "./query-provider";
import { themeClassName } from "./theme";

const fredoka = Fredoka({
  subsets: ["latin"],
  variable: "--font-fredoka",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Chatly",
  description: "Chat one-to-one with the people who matter on Chatly.",
};

export const viewport: Viewport = { themeColor: "#25D366", viewportFit: "cover" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={fredoka.variable}>
      <body className={themeClassName}>
        <QueryProvider>
          <div className="screen relative flex w-full flex-col overflow-hidden lg:has-[[data-chat-shell]]:max-w-6xl!">
            {children}
          </div>
        </QueryProvider>
        <Toaster />
      </body>
    </html>
  );
}
