import type { Metadata } from 'next'
import { GeistSans } from 'geist/font/sans'
import { GeistMono } from 'geist/font/mono'
import './globals.css'
import './studio.css'

export const metadata: Metadata = {
  title: 'ProtoForge — AI Hardware Studio',
  description: 'Describe a device, explore its circuit board and printable case, then download the files or request a custom build.',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body>{children}</body>
    </html>
  )
}
