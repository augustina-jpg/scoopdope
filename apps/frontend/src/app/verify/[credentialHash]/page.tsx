import type { Metadata } from 'next';
import VerifyCredentialClient from './VerifyCredentialClient';

const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL || 'https://scoopdope.com';

interface CredentialMetadataData {
  learnerName: string;
  courseName: string;
  issueDate: string;
}

function formatMetadataDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

export async function generateMetadata({
  params,
}: {
  params: { credentialHash: string };
}): Promise<Metadata> {
  const credentialHash = params?.credentialHash;
  const fallbackTitle = 'Certificate Verification';
  const fallbackDescription =
    'Verify the authenticity of an on-chain credential issued on scoopdope.';

  if (!credentialHash) {
    return {
      title: fallbackTitle,
      description: fallbackDescription,
      openGraph: {
        title: fallbackTitle,
        description: fallbackDescription,
        type: 'website',
        url: `${SITE_URL}/verify`,
      },
      twitter: {
        card: 'summary_large_image',
        title: fallbackTitle,
        description: fallbackDescription,
      },
    };
  }

  let data: CredentialMetadataData | null = null;
  try {
    const response = await fetch(
      `${API_BASE_URL}/v1/credentials/verify/${encodeURIComponent(
        credentialHash,
      )}`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      },
    );
    if (response.ok) {
      data = (await response.json()) as CredentialMetadataData;
    }
  } catch {
    data = null;
  }

  const title = data?.courseName
    ? `Certificate: ${data.courseName}`
    : fallbackTitle;
  const description = data?.learnerName
    ? `Issued to ${data.learnerName}${
        data.issueDate ? ` on ${formatMetadataDate(data.issueDate)}` : ''
      }`
    : fallbackDescription;
  const imageUrl = `${SITE_URL}/api/og/certificate/${encodeURIComponent(
    credentialHash,
  )}`;
  const pageUrl = `${SITE_URL}/verify/${encodeURIComponent(credentialHash)}`;

  return {
    title,
    description,
    openGraph: {
      title,
      description,
      type: 'website',
      url: pageUrl,
      images: [
        {
          url: imageUrl,
          width: 1200,
          height: 630,
          alt: title,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [imageUrl],
    },
  };
}

export default function VerifyCredentialPage() {
  return <VerifyCredentialClient />;
}

function getExplorerUrl(txHash: string): string {
  const base =
    STELLAR_NETWORK === 'mainnet' || STELLAR_NETWORK === 'public'
      ? 'https://stellar.expert/explorer/public'
      : 'https://stellar.expert/explorer/testnet';
  return `${base}/tx/${txHash}`;
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

export function VerifyCredentialClient() {
  const params = useParams<{ credentialHash: string }>();
  const credentialHash = params?.credentialHash;
  const [state, setState] = useState<FetchState>({ status: 'loading' });

  useEffect(() => {
    if (!credentialHash) {
      setState({ status: 'not-found' });
      return;
    }

    let cancelled = false;

    async function fetchCredential() {
      setState({ status: 'loading' });
      try {
        const response = await fetch(
          `${API_BASE_URL}/v1/credentials/verify/${encodeURIComponent(
            credentialHash as string,
          )}`,
          {
            method: 'GET',
            headers: { Accept: 'application/json' },
          },
        );

        if (cancelled) return;

        if (response.status === 404) {
          setState({ status: 'not-found' });
          return;
        }

        if (!response.ok) {
          setState({
            status: 'error',
            message: 'Unable to verify credential. Please try again later.',
          });
          return;
        }

        const data = (await response.json()) as CredentialData;
        if (cancelled) return;
        setState({ status: 'success', data });
      } catch {
        if (cancelled) return;
        setState({
          status: 'error',
          message: 'Unable to verify credential. Please try again later.',
        });
      }
    }

    fetchCredential();

    return () => {
      cancelled = true;
    };
  }, [credentialHash]);

  return (
    <main className="min-h-screen bg-gray-50 px-4 py-12">
      <div className="mx-auto w-full max-w-2xl">
        <header className="mb-8 text-center">
          <h1 className="text-3xl font-bold text-gray-900">
            Credential Verification
          </h1>
          <p className="mt-2 text-sm text-gray-600">
            Verify the authenticity of an on-chain credential.
          </p>
        </header>

        {state.status === 'loading' && (
          <div
            className="rounded-lg bg-white p-8 text-center shadow"
            role="status"
            aria-live="polite"
          >
            <p className="text-gray-600">Verifying credential…</p>
          </div>
        )}

        {state.status === 'not-found' && (
          <div
            className="rounded-lg border border-red-200 bg-white p-8 text-center shadow"
            role="alert"
          >
            <h2 className="text-xl font-semibold text-red-700">
              Credential Not Found
            </h2>
            <p className="mt-2 text-sm text-gray-600">
              No credential matches the provided hash. Please check the link and
              try again.
            </p>
          </div>
        )}

        {state.status === 'error' && (
          <div
            className="rounded-lg border border-yellow-200 bg-white p-8 text-center shadow"
            role="alert"
          >
            <h2 className="text-xl font-semibold text-yellow-700">
              Verification Unavailable
            </h2>
            <p className="mt-2 text-sm text-gray-600">{state.message}</p>
          </div>
        )}

        {state.status === 'success' && (
          <div className="rounded-lg bg-white p-8 shadow">
            <div className="mb-6 flex items-center justify-between">
              <h2 className="text-xl font-semibold text-gray-900">
                Credential Details
              </h2>
              <span
                className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-medium ${
                  state.data.verified
                    ? 'bg-green-100 text-green-800'
                    : 'bg-gray-100 text-gray-800'
                }`}
              >
                {state.data.verified
                  ? 'On-chain Verified'
                  : state.data.onChainStatus || 'Unverified'}
              </span>
            </div>

            <dl className="space-y-4">
              <div>
                <dt className="text-sm font-medium text-gray-500">
                  Learner Name
                </dt>
                <dd className="mt-1 text-base text-gray-900">
                  {state.data.learnerName}
                </dd>
              </div>
              <div>
                <dt className="text-sm font-medium text-gray-500">
                  Course Name
                </dt>
                <dd className="mt-1 text-base text-gray-900">
                  {state.data.courseName}
                </dd>
              </div>
              <div>
                <dt className="text-sm font-medium text-gray-500">
                  Issue Date
                </dt>
                <dd className="mt-1 text-base text-gray-900">
                  {formatDate(state.data.issueDate)}
                </dd>
              </div>
              <div>
                <dt className="text-sm font-medium text-gray-500">
                  On-chain Status
                </dt>
                <dd className="mt-1 text-base text-gray-900">
                  {state.data.onChainStatus || 'Unknown'}
                </dd>
              </div>
            </dl>

            {state.data.txHash && (
              <div className="mt-8 border-t border-gray-200 pt-6">
                <a
                  href={getExplorerUrl(state.data.txHash)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center text-sm font-medium text-blue-600 hover:text-blue-800"
                >
                  View transaction on Stellar Explorer
                  <span aria-hidden="true" className="ml-1">
                    ↗
                  </span>
                </a>
              </div>
            )}
          </div>
        )}
      </div>
    </main>
  );
}