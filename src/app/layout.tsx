import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { Toaster } from "sonner";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "AEGIS VAULT — Tu espacio digital. Bajo tu control.",
  description:
    "Plataforma integral de privacidad, almacenamiento y organización digital: archivos cifrados, bóvedas, notas privadas, gestor de contraseñas y códigos de invitación.",
  keywords: ["AEGIS VAULT", "privacidad", "bóveda digital", "almacenamiento seguro", "gestor de contraseñas"],
  icons: {
    icon: "/aegis-icon.svg",
  },
};

export const viewport: Viewport = {
  themeColor: "#315EFB",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es" suppressHydrationWarning data-palette="blue" data-mode="light">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased bg-background text-foreground`}
      >
        {children}
        <Toaster />
      </body>
    </html>
  );
}
