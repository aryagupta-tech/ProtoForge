import type { Metadata } from 'next'
import { Geist, Geist_Mono } from 'next/font/google'
import './globals.css'

const geist = Geist({ subsets: ['latin'], weight: ['400', '500'], variable: '--font-geist' })
const geistMono = Geist_Mono({ subsets: ['latin'], weight: ['400'], variable: '--font-geist-mono' })

export const metadata: Metadata = {
  title: 'ProtoForge: from a device idea to a buildable hardware package',
  description: 'Describe a device in plain English and get a spec, real parts with reasons, and the checks that prove it can be built.',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${geist.variable} ${geistMono.variable}`}>
      <head>
        <link rel="preconnect" href="https://api.fontshare.com" />
        <link rel="stylesheet" href="https://api.fontshare.com/v2/css?f[]=boska@500&display=swap" />
      </head>
      <body>{children}</body>
    </html>
  )
}
