export default function ViewerNotFound() {
  return (
    <div className="flex h-screen w-screen items-center justify-center bg-black text-white/80">
      <div className="text-center">
        <h1 className="text-2xl font-semibold">Link not available</h1>
        <p className="mt-2 text-sm text-white/60">
          This share link is invalid, expired, or the model is not ready yet.
        </p>
      </div>
    </div>
  );
}
