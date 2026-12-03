-- Logins that use "Sign in with Google/GitHub/…" instead of a password
ALTER TABLE "Password" ADD COLUMN "signInWith" TEXT;
