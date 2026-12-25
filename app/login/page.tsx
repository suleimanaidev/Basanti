import type { Metadata } from "next";
import dynamic from "next/dynamic";

// Lazy-load the login client (form + avatar + canvas effects) so the login
// route's HTML shell paints instantly; the interactive bundle loads after.
const LoginClient = dynamic(() => import("./login-client"), {
  loading: () => (
    <div className="login-shell">
      <div className="login-card-loading" aria-label="Loading sign-in" />
    </div>
  ),
});

export const metadata: Metadata = {
  title: "Sign In — Basanti Voice Assistant",
  description:
    "Sign in to Basanti, your bilingual (Urdu & English) voice assistant. Enter your password to start talking.",
};

export default function LoginPage() {
  return <LoginClient />;
}
