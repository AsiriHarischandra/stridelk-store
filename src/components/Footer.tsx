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
          <p className="mt-2">Discover a smarter way to shop. Explore products, enjoy a seamless ordering experience, and have your purchases delivered conveniently through our integrated SwiftDrop delivery service.</p>
        </div>
      </div>

      <div className="border-t border-white/10">
        <p className="mx-auto max-w-7xl px-4 py-4 text-xs leading-relaxed text-gray-400">
          <span className="font-semibold text-gray-300">Demo store notice:</span>{" "}
          StrideLK is a fictional store created for a University of Moratuwa Enterprise Application
          Development project. Products are not for sale, orders are not fulfilled, no payment is
          collected, and deliveries are simulated through SwiftDrop. Please do not enter real personal
          information.
        </p>
      </div>
    </footer>
  );
}