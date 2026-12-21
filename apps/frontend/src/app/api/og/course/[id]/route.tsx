import { ImageResponse } from 'next/og';
import { NextRequest } from 'next/server';

export const runtime = 'edge';

const WIDTH = 1200;
const HEIGHT = 630;

interface CourseData {
  title: string;
  description?: string;
  thumbnail?: string;
  instructor?: string;
}

async function fetchCourse(id: string): Promise<CourseData | null> {
  const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';
  try {
    const res = await fetch(`${apiUrl}/api/courses/${encodeURIComponent(id)}`, {
      headers: { Accept: 'application/json' },
      // Cache for 5 minutes to keep OG generation fast
      next: { revalidate: 300 },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const course = data?.course ?? data?.data ?? data;
    if (!course || typeof course !== 'object') return null;
    return {
      title: typeof course.title === 'string' ? course.title : 'Course',
      description:
        typeof course.description === 'string' ? course.description : undefined,
      thumbnail:
        typeof course.thumbnail === 'string'
          ? course.thumbnail
          : typeof course.image === 'string'
            ? course.image
            : undefined,
      instructor:
        typeof course.instructor === 'string'
          ? course.instructor
          : typeof course.instructor?.name === 'string'
            ? course.instructor.name
            : undefined,
    };
  } catch {
    return null;
  }
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

function resolveImageUrl(image: string | undefined, baseUrl: string): string | null {
  if (!image) return null;
  if (image.startsWith('http://') || image.startsWith('https://')) return image;
  if (image.startsWith('/')) return `${baseUrl}${image}`;
  return `${baseUrl}/${image}`;
}

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  const { id } = params;
  const baseUrl = process.env.NEXT_PUBLIC_SITE_URL || request.nextUrl.origin;

  const course = await fetchCourse(id);

  const title = course?.title || 'Learn Blockchain on scoopdope';
  const description = course?.description
    ? truncate(course.description, 160)
    : 'Master blockchain development with hands-on courses on scoopdope.';
  const thumbnailUrl = resolveImageUrl(course?.thumbnail, baseUrl);
  const instructor = course?.instructor;

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          backgroundColor: '#0b1020',
          color: '#ffffff',
          fontFamily: 'sans-serif',
          position: 'relative',
        }}
      >
        {thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={thumbnailUrl}
            alt=""
            width={WIDTH}
            height={HEIGHT}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              opacity: 0.35,
            }}
          />
        ) : null}

        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            height: '100%',
            background:
              'linear-gradient(135deg, rgba(11,16,32,0.92) 0%, rgba(11,16,32,0.65) 60%, rgba(11,16,32,0.9) 100%)',
            display: 'flex',
          }}
        />

        <div
          style={{
            position: 'relative',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            width: '100%',
            height: '100%',
            padding: '64px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              fontSize: 32,
              fontWeight: 700,
              letterSpacing: '-0.02em',
              color: '#7dd3fc',
            }}
          >
            scoopdope
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
            <div
              style={{
                fontSize: 64,
                fontWeight: 800,
                lineHeight: 1.1,
                letterSpacing: '-0.03em',
                maxWidth: 1000,
              }}
            >
              {truncate(title, 90)}
            </div>
            <div
              style={{
                fontSize: 30,
                lineHeight: 1.35,
                color: '#cbd5e1',
                maxWidth: 1000,
              }}
            >
              {description}
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 26,
              color: '#94a3b8',
            }}
          >
            <span>{instructor ? `Instructor: ${instructor}` : 'Blockchain Courses'}</span>
            <span>scoopdope</span>
          </div>
        </div>
      </div>
    ),
    {
      width: WIDTH,
      height: HEIGHT,
    },
  );
}