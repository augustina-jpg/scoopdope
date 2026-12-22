import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getCertificate } from '@/lib/stellar/certificate';
import VerifyActions from './VerifyActions';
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

interface VerifyPageProps {
  params: Promise<{ credentialHash: string }>;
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

function formatDate(value: string | number | Date): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return String(value);
  }
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export async function generateMetadata({
  params,
}: VerifyPageProps): Promise<Metadata> {
  const { credentialHash } = await params;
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

  if (data?.courseName || data?.learnerName) {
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

  const certificate = await getCertificate(credentialHash);

  if (!certificate) {
    return {
      title: 'Certificate Not Found',
      description: 'The requested certificate could not be found on-chain.',
    };
  }

  const learner =
    certificate.studentName || certificate.studentPseudonym || 'Anonymous Learner';
  const status = certificate.revoked ? 'Revoked' : 'Valid';
  const title = `${certificate.courseTitle} — ${learner}`;
  const description = `${status} certificate issued by ${certificate.issuer} on ${formatDate(
    certificate.issuedAt,
  )}.`;

  return {
    title,
    description,
    openGraph: {
      title,
      description,
      type: 'website',
    },
    twitter: {
      card: 'summary',
      title,
      description,
    },
  };
}

export default async function VerifyCertificatePage({ params }: VerifyPageProps) {
  const { credentialHash } = await params;
  const certificate = await getCertificate(credentialHash);

  if (!certificate) {
    notFound();
  }

  const learner =
    certificate.studentName || certificate.studentPseudonym || 'Anonymous Learner';
  const isRevoked = certificate.revoked;

  return (
    <main className="min-h-screen bg-gray-50 px-4 py-12">
      <div className="mx-auto w-full max-w-2xl">
        <header className="mb-8 text-center">
          <h1 className="text-3xl font-bold text-gray-900">
            Certificate Verification
          </h1>
          <p className="mt-2 text-sm text-gray-600">
            Verify the authenticity of an on-chain certificate.
          </p>
        </header>

        <section
          className="rounded-lg bg-white p-8 shadow"
          aria-labelledby="certificate-details-heading"
        >
          <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
            <h2
              id="certificate-details-heading"
              className="text-xl font-semibold text-gray-900"
            >
              Certificate Details
            </h2>
            <span
              role="status"
              aria-label={
                isRevoked
                  ? 'Certificate status: Revoked'
                  : 'Certificate status: Valid'
              }
              className={`inline-flex items-center rounded-full px-4 py-1.5 text-sm font-semibold ${
                isRevoked
                  ? 'bg-red-100 text-red-800'
                  : 'bg-green-100 text-green-800'
              }`}
            >
              {isRevoked ? '✗ Revoked' : '✓ Valid'}
            </span>
          </div>

          {isRevoked && certificate.revocationReason && (
            <div
              role="alert"
              className="mb-6 rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800"
            >
              <span className="font-semibold">Revocation reason: </span>
              {certificate.revocationReason}
            </div>
          )}

          <dl className="space-y-4">
            <div>
              <dt className="text-sm font-medium text-gray-500">
                {certificate.studentName ? 'Student Name' : 'Student Pseudonym'}
              </dt>
              <dd className="mt-1 text-base text-gray-900">{learner}</dd>
            </div>
            <div>
              <dt className="text-sm font-medium text-gray-500">Course Title</dt>
              <dd className="mt-1 text-base text-gray-900">
                {certificate.courseTitle}
              </dd>
            </div>
            <div>
              <dt className="text-sm font-medium text-gray-500">Issuer</dt>
              <dd className="mt-1 text-base text-gray-900">
                {certificate.issuer}
              </dd>
            </div>
            <div>
              <dt className="text-sm font-medium text-gray-500">
                Issuance Date
              </dt>
              <dd className="mt-1 text-base text-gray-900">
                {formatDate(certificate.issuedAt)}
              </dd>
            </div>
            <div>
              <dt className="text-sm font-medium text-gray-500">
                Certificate ID
              </dt>
              <dd className="mt-1 break-all font-mono text-sm text-gray-900">
                {credentialHash}
              </dd>
            </div>
          </dl>

          <VerifyActions
            certificateId={credentialHash}
            learner={learner}
            courseTitle={certificate.courseTitle}
            issuer={certificate.issuer}
            issuedAt={formatDate(certificate.issuedAt)}
            revoked={isRevoked}
          />
        </section>

        <VerifyCredentialClient />
      </div>
    </main>
  );
}