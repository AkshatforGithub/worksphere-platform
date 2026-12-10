import { redirect } from "next/navigation";

/** `/` is normally redirected by the proxy to the role's home; this is the fallback. */
export default function RootPage() {
  redirect("/login");
}
