import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";

/**
 * Every dashboard page must await this before it reads any data. The check in
 * the dashboard layout is not enough: Next.js renders a page alongside its
 * layout, and can render it without the layout, so an unguarded page sends its
 * data to signed-out requests even though the browser shows the login page.
 */
export async function requireUser() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  return session.user;
}
