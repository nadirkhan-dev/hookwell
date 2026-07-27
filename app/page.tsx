import { redirect } from "next/navigation";

/** The dashboard root is the endpoint list. */
export default function HomePage() {
  redirect("/endpoints");
}
