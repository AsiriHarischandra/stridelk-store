export default function Footer() {
  return (
    <footer className="mt-16 bg-brand-dark text-sm text-gray-300">
      <div className="mx-auto grid max-w-7xl gap-6 px-4 py-10 md:grid-cols-3">
        <div>
          <p className="text-lg font-bold text-white">Stride<span className="text-accent">LK</span></p>
          <p className="mt-2">Shoes for every step, delivered island-wide.</p>
        </div>
        <div>
          <p className="font-semibold text-white">Help</p>
          <p className="mt-2">Cash on delivery · 1–3 day delivery · Easy tracking</p>
        </div>
        <div>
          <p className="font-semibold text-white">About this site</p>
          <p className="mt-2">A university demo store (UoM EAD project) using the SwiftDrop courier API. Not a real business.</p>
        </div>
      </div>
    </footer>
  );
}