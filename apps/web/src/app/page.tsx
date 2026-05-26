import Link from 'next/link';

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center px-6">
      <h1 className="text-4xl font-semibold tracking-tight">ViewMark</h1>
      <p className="mt-3 text-ink-200/80">
        Client review & approval for interior design projects in the browser.
      </p>
      <div className="mt-8">
        <Link
          href="/dashboard"
          className="inline-flex items-center rounded-md bg-white px-4 py-2 text-sm font-medium text-ink-900 hover:bg-ink-200"
        >
          Open dashboard
        </Link>
      </div>
    </main>
  );
}
