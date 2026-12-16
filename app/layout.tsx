import type { Metadata } from 'next'
import './globals.css'

export const metadata: Metadata = {
  title: 'ProtoForge: from a device idea to a buildable hardware package',
  description: 'Describe a device in plain English and get a spec, real parts with reasons, and the checks that prove it can be built.',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://api.fontshare.com" />
        <link rel="stylesheet" href="https://api.fontshare.com/v2/css?f[]=boska@500&display=swap" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500&family=Geist+Mono&display=swap" />
      </head>
      <body>{children}</body>
    </html>
  )
}
