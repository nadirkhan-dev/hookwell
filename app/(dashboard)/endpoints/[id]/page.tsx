import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EndpointWorkspace } from "@/components/EndpointWorkspace";
import { getEndpointStats } from "@/lib/repo";

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ id: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const endpoint = getEndpointStats((await params).id);
  return { title: endpoint?.name ?? "Endpoint" };
}

export default async function EndpointPage({ params }: PageProps) {
  const endpoint = getEndpointStats((await params).id);
  if (!endpoint) notFound();

  return <EndpointWorkspace endpoint={endpoint} />;
}
