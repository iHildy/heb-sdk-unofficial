export type OAuthInterstitialDecision =
  | { type: 'wait' }
  | { type: 'reload'; url: string }
  | { type: 'redirect'; url: string }
  | { type: 'open-sign-in'; forceRedirectUrl: string };

/**
 * What the /authorize interstitial should do once the SPA has config.
 * A signed-in Clerk session is synced by reloading the same authorize URL
 * (OAuth query included) so the server can see the session cookie and
 * redirect back to the OAuth client with the authorization code.
 */
export function decideOAuthInterstitialNavigation(input: {
  isLoaded: boolean;
  hasUser: boolean;
  signInUrl?: string | null;
  currentUrl: string;
  now?: number;
}): OAuthInterstitialDecision {
  if (!input.isLoaded) {
    return { type: 'wait' };
  }

  if (input.hasUser) {
    const url = new URL(input.currentUrl);
    url.searchParams.set('_t', String(input.now ?? Date.now()));
    return { type: 'reload', url: url.toString() };
  }

  if (input.signInUrl) {
    return { type: 'redirect', url: input.signInUrl };
  }

  return { type: 'open-sign-in', forceRedirectUrl: input.currentUrl };
}
