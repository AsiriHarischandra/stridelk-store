import Link from "next/link";
import { notFound } from "next/navigation";
import { toStatusDTO } from "@/lib/tracking";
import { findByTrackingNumber } from "@/lib/tracking-lookup";
import LiveOrderStatus from "@/components/LiveOrderStatus";

export const metadata = { title: "Delivery tracking – StrideLK" };
export const dynamic = "force-dynamic";

/** Public tracking: delivery status and timeline only. No name, address, phone, items or prices. */
export default async function PublicTrackingPage({ params }: { params: Promise<{ trackingNumber: string }> }) {
  const { trackingNumber } = await params;
  const order = await findByTrackingNumber(decodeURIComponent(trackingNumber));
  if (!order?.trackingNumber) notFound();

  return (
    <div className="mx-auto max-w-2xl px-4 py-8">
      <h1 className="text-2xl font-bold">Delivery tracking</h1>
      <p className="mt-1 text-sm text-gray-500">Updates appear here automatically.</p>
      <div className="mt-6">
        <LiveOrderStatus
          key={order.updatedAt.toISOString()}
          initial={toStatusDTO(order)}
          statusUrl={`/api/track/${encodeURIComponent(order.trackingNumber)}`}
        />
      </div>
      <Link href="/track" className="mt-6 inline-block text-sm text-gray-500 underline">Track another delivery</Link>
    </div>
  );
}
