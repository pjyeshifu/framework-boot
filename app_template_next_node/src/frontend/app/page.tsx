'use client';

import { CircleCheck, CircleX, LoaderCircle, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { checkService } from '@/lib/api';
import { messages } from '@/locales/zh-cn';

type Status = 'loading' | 'available' | 'unavailable';
const statusIcons = {
  loading: LoaderCircle,
  available: CircleCheck,
  unavailable: CircleX,
};

export default function Page() {
  const [status, setStatus] = useState<Status>('loading');
  const request = useRef<AbortController | null>(null);

  function refresh() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setStatus('loading');
    void checkService(controller.signal).then(
      (available) => {
        if (!controller.signal.aborted)
          setStatus(available ? 'available' : 'unavailable');
      },
      () => {
        if (!controller.signal.aborted) setStatus('unavailable');
      },
    );
  }

  useEffect(() => {
    refresh();
    return () => request.current?.abort();
  }, []);

  const Icon = statusIcons[status];
  return (
    <main className="mx-auto w-full max-w-3xl px-5 py-12 sm:px-8 sm:py-20">
      <h1 className="text-2xl font-semibold">{messages.title}</h1>
      <section
        className="mt-6 flex flex-wrap items-center justify-between gap-4 border-y border-border py-5"
        aria-label={messages.label}
      >
        <div className="min-w-0">
          <h2 className="text-sm font-medium">{messages.label}</h2>
          <p
            role="status"
            className={`mt-2 flex min-h-6 items-center gap-2 text-sm ${status === 'unavailable' ? 'text-feedback' : 'text-primary'}`}
          >
            <Icon
              aria-hidden="true"
              size={17}
              className={
                status === 'loading' ? 'motion-safe:animate-spin' : undefined
              }
            />
            {messages[status]}
          </p>
        </div>
        <Button
          variant="outline"
          onClick={refresh}
          disabled={status === 'loading'}
        >
          <RefreshCw aria-hidden="true" size={15} />
          {messages.retry}
        </Button>
      </section>
    </main>
  );
}
