import type { Metadata } from 'next'
import './globals.css'

export const metadata: Metadata = {
  title: 'ProtoForge',
  description: 'Plain-English device idea to a buildable, validated hardware package.',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen font-sans antialiased">{children}</body>
    </html>
  )
}
