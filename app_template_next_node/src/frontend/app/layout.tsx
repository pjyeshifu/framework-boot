import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { messages } from '@/locales/zh-cn';
import '@/styles/globals.css';

export const metadata: Metadata = { title: messages.title };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body className="font-sans">{children}</body>
    </html>
  );
}
