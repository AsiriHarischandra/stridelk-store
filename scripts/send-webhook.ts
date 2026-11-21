/**
 * Sends one signed SwiftDrop-style webhook to a StrideLK deployment, for manual checks.
 *   npm run webhook:test -- <merchantOrderReference> <parcelId> <trackingNumber> <newStatus> <sequence> [--bad-signature]
 * Uses SWIFTDROP_WEBHOOK_SECRET and MOCK_WEBHOOK_URL (or NEXT_PUBLIC_SITE_URL) from the environment.
 */
import { buildParcelEvent, postSignedEvent } from "../src/lib/swiftdrop/simulator";

async function main() {
  const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const bad = process.argv.includes("--bad-signature");
  const [ref, parcelId, trackingNumber, status, seq] = args;
  if (!ref || !parcelId || !trackingNumber || !status || !seq) {
    console.error("Usage: send-webhook <merchantOrderReference> <parcelId> <trackingNumber> <newStatus> <sequence> [--bad-signature]");
    process.exit(1);
  }
  const event = buildParcelEvent(
    { merchantOrderReference: ref, parcelId, trackingNumber, deliveryStatus: null, deliverySequence: 0, deliveryAttempt: null, districtCode: "CMB" },
    status, Number(seq),
  );
  const res = await postSignedEvent(event, { badSignature: bad });
  console.log(res.status, res.text);
}

main().catch((e) => { console.error(e); process.exit(1); });
