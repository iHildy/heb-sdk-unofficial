import { useClerk, useUser } from '@clerk/clerk-react';
import { Loader2 } from 'lucide-react';
import { useEffect } from 'react';
import { decideOAuthInterstitialNavigation } from './oauthNavigation';

function Redirecting({ message }: { message: string }) {
  return (
    <div className="flex flex-col items-center justify-center min-h-[60vh]">
      <Loader2 className="w-10 h-10 text-heb-red animate-spin mb-4" />
      <p className="text-heb-gray font-medium">{message}</p>
    </div>
  );
}

export function OAuthSignInFallback() {
  const signInUrl = window.__connectConfig?.signInUrl;

  useEffect(() => {
    const decision = decideOAuthInterstitialNavigation({
      isLoaded: true,
      hasUser: false,
      signInUrl,
      currentUrl: window.location.href,
    });
    if (decision.type === 'redirect') {
      window.location.href = decision.url;
    }
  }, [signInUrl]);

  return <Redirecting message={signInUrl ? 'Redirecting...' : 'Sign-in is not configured.'} />;
}

export default function OAuthInterstitial() {
  const { user, isLoaded } = useUser();
  const { openSignIn } = useClerk();

  useEffect(() => {
    const decision = decideOAuthInterstitialNavigation({
      isLoaded,
      hasUser: Boolean(user),
      signInUrl: window.__connectConfig?.signInUrl,
      currentUrl: window.location.href,
    });

    if (decision.type === 'reload' || decision.type === 'redirect') {
      // Reload keeps the OAuth query (client, challenge, state, redirect_uri).
      // The server then redirects the browser back to the OAuth client with the code.
      window.location.href = decision.url;
      return;
    }

    if (decision.type === 'open-sign-in') {
      openSignIn({ forceRedirectUrl: decision.forceRedirectUrl });
    }
  }, [user, isLoaded, openSignIn]);

  return <Redirecting message="Redirecting..." />;
}
