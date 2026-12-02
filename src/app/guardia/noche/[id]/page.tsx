import { notFound, redirect } from "next/navigation";

import NightView from "@/components/guardia/NightView";
import { auth } from "@/server/auth";
import { getNightDetail } from "@/server/services/guardia/night-detail";
import { nightKeyFromParam } from "@/server/services/guardia/nights-store";

export default async function NightPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await auth();
  if (!session) {
    redirect("/login");
  }
  if (!process.env.PLUTO_DATABASE_URL?.trim()) {
    redirect("/guardia");
  }

  const { id } = await params;
  const key = nightKeyFromParam(id);
  if (!key) notFound();

  const night = await getNightDetail(key);
  if (!night) notFound();

  return <NightView night={night} />;
}
