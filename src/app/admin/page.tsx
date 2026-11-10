import { requireAdmin } from "@/lib/session";

export default async function AdminPage() {
  const admin = await requireAdmin();
  return (
    <div className="mx-auto max-w-7xl px-4 py-8">
      <h1 className="text-2xl font-bold">Store admin</h1>
      <p className="mt-2 text-gray-600">Logged in as {admin.email}. The order table comes in Module 8.</p>
    </div>
  );
}