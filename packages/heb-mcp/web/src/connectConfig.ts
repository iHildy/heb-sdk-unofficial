export function clerkPublishableKey(): string | undefined {
  const key = window.__connectConfig?.clerkPublishableKey || import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;
  return key || undefined;
}
