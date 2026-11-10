import { requireUser } from "@/lib/session";

export default async function MyOrdersPage() {
  const user = await requireUser("/account/orders");
  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <h1 className="text-2xl font-bold">My Orders</h1>
      <p className="mt-2 text-gray-600">Hi {user.name}, your orders will appear here (Module 6).</p>
    </div>
  );
}