import type { Metadata } from "next";
import LoginClient from "./login-client";

export const metadata: Metadata = {
  title: "Sign In — Basanti Voice Assistant",
  description:
    "Sign in to Basanti, your bilingual (Urdu & English) voice assistant. Enter your password to start talking.",
};

export default function LoginPage() {
  return <LoginClient />;
}
