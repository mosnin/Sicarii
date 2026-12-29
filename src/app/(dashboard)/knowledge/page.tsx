import { Knowledge } from "./knowledge";

export default function Page() {
  return <Knowledge stream={!!process.env.SCALAR_LIVE_POSTGRES_URL} />;
}
