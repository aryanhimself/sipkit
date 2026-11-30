import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { Softphone } from '@/softphone';
import { createPhone } from '@/test/utils';

afterEach(() => localStorage.clear());

async function conference(numbers: string[]) {
  const phone = createPhone({ maxLines: 8 });
  render(<Softphone softphone={phone} toaster={false} />);
  await waitFor(() => expect(screen.getByTestId('registration-pill').dataset.state).toBe('registered'));
  for (const n of numbers) {
    await act(async () => {
      await phone.call(n);
    });
    await waitFor(() => expect(phone.getSnapshot().calls.find((c) => c.remoteNumber === n)?.state).toBe('connected'));
  }
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Merge' }));
  const panel = await screen.findByRole('region', { name: 'Conference' });
  return { phone, user, panel };
}

describe('conference participants show / hide', () => {
  it('auto: shows up to 3 parties, and the user can hide them', async () => {
    const { user, panel } = await conference(['1002', '1003', '1004']);
    const toggle = within(panel).getByTestId('conference-toggle');
    const list = within(panel).getByTestId('conference-parties');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-controls')).toBe(list.id);
    expect(list.hidden).toBe(false);
    await user.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('Show participants (3)');
    expect(list.hidden).toBe(true);
    // End / Split stay reachable while hidden.
    expect(within(panel).getByTestId('conference-end')).toBeTruthy();
  });

  it('auto: collapses above 3 parties; the header keeps the count', async () => {
    const { user, panel } = await conference(['1002', '1003', '1004', '1005']);
    expect(within(panel).getByTestId('conference-parties').hidden).toBe(true);
    expect(within(panel).getByText(/4 parties/)).toBeTruthy();
    await user.click(within(panel).getByRole('button', { name: 'Show participants (4)' }));
    expect(within(panel).getByTestId('conference-parties').hidden).toBe(false);
    expect(within(panel).getAllByTestId('conference-party')).toHaveLength(4);
  });

  it('follows the Settings choice', async () => {
    localStorage.setItem('sipkit:call-prefs:1001', JSON.stringify({ conferenceParticipants: 'collapsed' }));
    const { panel } = await conference(['1002', '1003']);
    expect(within(panel).getByTestId('conference-parties').hidden).toBe(true);
  });

  it('"Always show" keeps a big conference open', async () => {
    localStorage.setItem('sipkit:call-prefs:1001', JSON.stringify({ conferenceParticipants: 'always' }));
    const { panel } = await conference(['1002', '1003', '1004', '1005', '1006']);
    expect(within(panel).getByTestId('conference-parties').hidden).toBe(false);
  });
});

describe('Settings → Calls', () => {
  it('changes the number of lines and the participant list mode, saved per account', async () => {
    const phone = createPhone();
    const user = userEvent.setup();
    render(<Softphone softphone={phone} toaster={false} />);
    await waitFor(() => expect(screen.getByTestId('registration-pill').dataset.state).toBe('registered'));
    await user.click(screen.getByRole('tab', { name: 'Settings' }));
    const lines = screen.getByLabelText('Lines') as HTMLSelectElement;
    expect(lines.value).toBe('4');
    await user.selectOptions(lines, '6');
    await waitFor(() => expect(phone.config.maxLines).toBe(6));
    await user.selectOptions(screen.getByLabelText('Conference participants'), 'always');
    expect(JSON.parse(localStorage.getItem('sipkit:call-prefs:1001')!)).toEqual({ maxLines: 6, conferenceParticipants: 'always' });
  });

  it('restores the saved line count on the next start', async () => {
    localStorage.setItem('sipkit:call-prefs:1001', JSON.stringify({ maxLines: 2 }));
    const phone = createPhone();
    render(<Softphone softphone={phone} toaster={false} />);
    await waitFor(() => expect(phone.config.maxLines).toBe(2));
  });
});
