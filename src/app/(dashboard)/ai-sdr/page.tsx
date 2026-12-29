import { SalesDevelopment } from "./workspace";

export default function Page() {
  return <SalesDevelopment stream={!!process.env.SCALAR_LIVE_POSTGRES_URL} />;
}
