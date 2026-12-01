import Link from "next/link";

export default function NotFound() {
  return (
    <main id="main" tabIndex={-1} className="flex-1 flex items-center justify-center p-10 text-center focus:outline-none">
      <div>
        <h1 className="font-display text-3xl font-semibold">Not found</h1>
        <p className="text-muted mt-2">That page doesn&apos;t exist, or you don&apos;t have access to it. If somebody sent you this link, ask them for a new one.</p>
        <Link href="/" className="inline-block mt-4 text-primary underline-offset-2 hover:underline">
          Back to trips
        </Link>
      </div>
    </main>
  );
}
