import { redirect } from "next/navigation";
export default function Page(){ redirect("/api/auth/admetos/login?switch=1&redirect_url=%2Fdashboard"); }
