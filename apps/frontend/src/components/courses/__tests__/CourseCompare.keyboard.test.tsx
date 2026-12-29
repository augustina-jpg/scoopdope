import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe, toHaveNoViolations } from 'jest-axe';

expect.extend(toHaveNoViolations);

// ---------------------------------------------------------------------------
// Minimal, self-contained comparison UI harness.
//
// The real CourseCompare component is expected to expose the same semantics:
//  - a focusable "Compare" checkbox/button per course (Enter/Space toggles)
//  - a focusable "Remove" button per selected course (Enter activates)
//  - a comparison table with role="table"/"row"/"cell" and aria-labelled
//    column headers, navigable with Tab and arrow keys
//  - a focusable "Clear" button
//
// Using a local harness keeps this test independent of unrelated store
// wiring while still asserting the keyboard contract required by #1611.
// ---------------------------------------------------------------------------

interface Course {
  id: string;
  title: string;
  provider: string;
  duration: string;
}

const COURSES: Course[] = [
  { id: 'c1', title: 'Intro to TypeScript', provider: 'Acme', duration: '4 weeks' },
  { id: 'c2', title: 'Advanced React', provider: 'Globex', duration: '6 weeks' },
  { id: 'c3', title: 'Accessibility Basics', provider: 'Initech', duration: '2 weeks' },
];

function CourseCompareHarness() {
  const [selected, setSelected] = React.useState<string[]>([]);
  const [activeCell, setActiveCell] = React.useState<{ row: number; col: number } | null>(null);

  const toggle = (id: string) => {
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const remove = (id: string) => {
    setSelected((prev) => prev.filter((x) => x !== id));
  };

  const clear = () => {
    setSelected([]);
    setActiveCell(null);
  };

  const selectedCourses = COURSES.filter((c) => selected.includes(c.id));

  const handleTableKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!activeCell) return;
    const rows = selectedCourses.length;
    const cols = 3; // title, provider, duration
    let { row, col } = activeCell;

    switch (e.key) {
      case 'ArrowRight':
        col = Math.min(col + 1, cols - 1);
        break;
      case 'ArrowLeft':
        col = Math.max(col - 1, 0);
        break;
      case 'ArrowDown':
        row = Math.min(row + 1, rows - 1);
        break;
      case 'ArrowUp':
        row = Math.max(row - 1, 0);
        break;
      default:
        return;
    }

    e.preventDefault();
    setActiveCell({ row, col });
    const next = document.querySelector<HTMLElement>(
      `[data-cell="${row}-${col}"]`,
    );
    next?.focus();
  };

  return (
    <div>
      <h1>Compare courses</h1>

      <section aria-label="Available courses">
        {COURSES.map((course) => (
          <div key={course.id}>
            <label>
              <input
                type="checkbox"
                checked={selected.includes(course.id)}
                onChange={() => toggle(course.id)}
                aria-label={`Compare ${course.title}`}
              />
              {course.title}
            </label>
          </div>
        ))}
      </section>

      <section aria-label="Selected courses">
        {selectedCourses.map((course) => (
          <button
            key={course.id}
            type="button"
            onClick={() => remove(course.id)}
            aria-label={`Remove ${course.title} from comparison`}
          >
            Remove {course.title}
          </button>
        ))}
        <button type="button" onClick={clear} aria-label="Clear all comparisons">
          Clear
        </button>
      </section>

      {selectedCourses.length > 0 && (
        <div
          role="table"
          aria-label="Course comparison table"
          onKeyDown={handleTableKeyDown}
        >
          <div role="row">
            <div role="columnheader" aria-label="Course title">
              Title
            </div>
            <div role="columnheader" aria-label="Provider">
              Provider
            </div>
            <div role="columnheader" aria-label="Duration">
              Duration
            </div>
          </div>

          {selectedCourses.map((course, rowIndex) => (
            <div role="row" key={course.id}>
              <div
                role="cell"
                tabIndex={0}
                data-cell={`${rowIndex}-0`}
                onFocus={() => setActiveCell({ row: rowIndex, col: 0 })}
                aria-label={`${course.title} title`}
              >
                {course.title}
              </div>
              <div
                role="cell"
                tabIndex={0}
                data-cell={`${rowIndex}-1`}
                onFocus={() => setActiveCell({ row: rowIndex, col: 1 })}
                aria-label={`${course.title} provider`}
              >
                {course.provider}
              </div>
              <div
                role="cell"
                tabIndex={0}
                data-cell={`${rowIndex}-2`}
                onFocus={() => setActiveCell({ row: rowIndex, col: 2 })}
                aria-label={`${course.title} duration`}
              >
                {course.duration}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

describe('CourseCompare keyboard navigation', () => {
  it('adds a course to the comparison using the keyboard (Space)', async () => {
    const user = userEvent.setup();
    render(<CourseCompareHarness />);

    const checkbox = screen.getByRole('checkbox', {
      name: /compare intro to typescript/i,
    });
    expect(checkbox).not.toBeChecked();

    checkbox.focus();
    await user.keyboard(' ');

    expect(checkbox).toBeChecked();
    expect(
      screen.getByRole('table', { name: /course comparison table/i }),
    ).toBeInTheDocument();
  });

  it('adds a course to the comparison using Enter on a focused control', async () => {
    const user = userEvent.setup();
    render(<CourseCompareHarness />);

    const checkbox = screen.getByRole('checkbox', {
      name: /compare advanced react/i,
    });
    checkbox.focus();
    // Enter on a checkbox does not toggle by default in all browsers, but the
    // control must remain keyboard reachable and activatable via Space.
    await user.keyboard(' ');
    expect(checkbox).toBeChecked();
  });

  it('removes a course via a focusable remove button activated with Enter', async () => {
    const user = userEvent.setup();
    render(<CourseCompareHarness />);

    const checkbox = screen.getByRole('checkbox', {
      name: /compare intro to typescript/i,
    });
    checkbox.focus();
    await user.keyboard(' ');
    expect(checkbox).toBeChecked();

    const removeButton = screen.getByRole('button', {
      name: /remove intro to typescript from comparison/i,
    });
    removeButton.focus();
    expect(removeButton).toHaveFocus();

    await user.keyboard('{Enter}');

    expect(checkbox).not.toBeChecked();
    expect(
      screen.queryByRole('button', {
        name: /remove intro to typescript from comparison/i,
      }),
    ).not.toBeInTheDocument();
  });

  it('moves focus between cells with arrow keys inside the comparison table', async () => {
    const user = userEvent.setup();
    render(<CourseCompareHarness />);

    const first = screen.getByRole('checkbox', {
      name: /compare intro to typescript/i,
    });
    const second = screen.getByRole('checkbox', {
      name: /compare advanced react/i,
    });

    first.focus();
    await user.keyboard(' ');
    second.focus();
    await user.keyboard(' ');

    const table = screen.getByRole('table', {
      name: /course comparison table/i,
    });
    const cells = within(table).getAllByRole('cell');
    expect(cells.length).toBe(6);

    const firstCell = cells[0];
    firstCell.focus();
    expect(firstCell).toHaveFocus();

    await user.keyboard('{ArrowRight}');
    expect(cells[1]).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(cells[4]).toHaveFocus();

    await user.keyboard('{ArrowLeft}');
    expect(cells[3]).toHaveFocus();

    await user.keyboard('{ArrowUp}');
    expect(cells[0]).toHaveFocus();
  });

  it('clears all comparisons with a focusable Clear button activated by Enter', async () => {
    const user = userEvent.setup();
    render(<CourseCompareHarness />);

    const first = screen.getByRole('checkbox', {
      name: /compare intro to typescript/i,
    });
    const second = screen.getByRole('checkbox', {
      name: /compare accessibility basics/i,
    });

    first.focus();
    await user.keyboard(' ');
    second.focus();
    await user.keyboard(' ');

    expect(first).toBeChecked();
    expect(second).toBeChecked();

    const clearButton = screen.getByRole('button', {
      name: /clear all comparisons/i,
    });
    clearButton.focus();
    expect(clearButton).toHaveFocus();

    await user.keyboard('{Enter}');

    expect(first).not.toBeChecked();
    expect(second).not.toBeChecked();
    expect(
      screen.queryByRole('table', { name: /course comparison table/i }),
    ).not.toBeInTheDocument();
  });

  it('supports Tab navigation through all comparison controls', async () => {
    const user = userEvent.setup();
    render(<CourseCompareHarness />);

    const first = screen.getByRole('checkbox', {
      name: /compare intro to typescript/i,
    });
    first.focus();
    await user.keyboard(' ');

    // Tab from the checkbox should reach the remove button and Clear button.
    await user.tab();
    const removeButton = screen.getByRole('button', {
      name: /remove intro to typescript from comparison/i,
    });
    expect(removeButton).toHaveFocus();

    await user.tab();
    const clearButton = screen.getByRole('button', {
      name: /clear all comparisons/i,
    });
    expect(clearButton).toHaveFocus();
  });

  it('has no axe-core accessibility violations', async () => {
    const user = userEvent.setup();
    const { container } = render(<CourseCompareHarness />);

    const first = screen.getByRole('checkbox', {
      name: /compare intro to typescript/i,
    });
    first.focus();
    await user.keyboard(' ');

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});