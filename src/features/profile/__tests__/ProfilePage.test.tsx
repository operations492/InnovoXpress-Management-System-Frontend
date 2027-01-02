import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppProviders } from '@/app/providers';
import { TopNav } from '@/components/TopNav/TopNav';
import { supabase } from '@/lib/supabase';
import { ProfilePage } from '../ProfilePage';

const ME = { id: 'u1', email: 'sara@innovoxpress.com', name: 'Sara Ahmed', role: 'operator', active: true, driver: null };
const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

let sent: Record<string, string>[];
let answer: (body: Record<string, string>) => Promise<Response>;

beforeEach(() => {
  sent = [];
  answer = (body) => json({ user: { ...ME, ...(body.name && { name: body.name }), ...(body.email && { email: body.email }) } });
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) return json({ user: ME });
      if (url.endsWith('/api/users/me') && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body));
        sent.push(body);
        return answer(body);
      }
      return json({ error: { code: 'NOT_FOUND', message: 'no' } }, 404);
    }),
  );
  vi.mocked(supabase.auth.signInWithPassword).mockClear();
});
afterEach(cleanup);

async function open() {
  render(
    <AppProviders>
      <TopNav />
      <ProfilePage />
    </AppProviders>,
  );
  const details = within(await screen.findByRole('form', { name: 'Name and email' }));
  return { user: userEvent.setup(), details, password: within(screen.getByRole('form', { name: 'Password' })) };
}

describe('My profile', () => {
  it('saves a new name without a password, and shows it everywhere at once', async () => {
    const { user, details } = await open();
    const name = details.getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Sara Khan{Enter}');
    expect(await details.findByText('Saved')).toBeInTheDocument();
    expect(sent).toEqual([{ name: 'Sara Khan' }]);
    expect(screen.getByRole('heading', { name: /Sara Khan/ })).toBeInTheDocument();
    expect(screen.getByLabelText('Signed in as Sara Khan')).toBeInTheDocument();
  });

  it('asks for the current password once the email changes, and shows a wrong one on its field', async () => {
    const { user, details } = await open();
    expect(details.queryByLabelText('Current password')).toBeNull();
    const email = details.getByLabelText('Email');
    await user.clear(email);
    await user.type(email, 'sara.k@innovoxpress.com');
    await user.click(details.getByRole('button', { name: 'Save changes' }));
    expect(details.getByText('Enter your current password')).toBeInTheDocument();
    expect(sent).toEqual([]);

    answer = () => json({ error: { code: 'WRONG_PASSWORD', message: 'This is not your current password' } }, 422);
    await user.type(details.getByLabelText('Current password'), 'nope{Enter}');
    expect(await details.findByText('This is not your current password')).toBeInTheDocument();
    expect(email).toHaveValue('sara.k@innovoxpress.com');

    answer = () => json({ error: { code: 'CONFLICT', message: 'That email already has an account' } }, 409);
    await user.click(details.getByRole('button', { name: 'Save changes' }));
    expect(await details.findByText('That email already has an account')).toBeInTheDocument();
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
  });

  it('changes the password and signs in again with the new one, so nobody is thrown out', async () => {
    const { user, password } = await open();
    await user.type(password.getByLabelText('Current password'), 'old-password');
    await user.type(password.getByLabelText('New password'), 'short');
    await user.type(password.getByLabelText('Repeat new password'), 'other');
    await user.click(password.getByRole('button', { name: 'Change password' }));
    expect(password.getByText('Use 8 characters or more')).toBeInTheDocument();
    expect(password.getByText('Not the same as the new password')).toBeInTheDocument();
    expect(sent).toEqual([]);

    for (const label of ['New password', 'Repeat new password']) {
      await user.clear(password.getByLabelText(label));
      await user.type(password.getByLabelText(label), 'a-better-one');
    }
    await user.click(password.getByRole('button', { name: 'Change password' }));
    expect(await password.findByText('Password changed')).toBeInTheDocument();
    expect(sent).toEqual([{ newPassword: 'a-better-one', currentPassword: 'old-password' }]);
    expect(supabase.auth.signInWithPassword).toHaveBeenCalledWith({ email: ME.email, password: 'a-better-one' });
    await waitFor(() => expect(password.getByLabelText('New password')).toHaveValue(''));
  });

  it('sends nothing when nothing changed, and is in the user menu', async () => {
    const { user, details, password } = await open();
    await user.click(details.getByRole('button', { name: 'Save changes' }));
    await user.click(password.getByRole('button', { name: 'Change password' }));
    expect(sent).toEqual([]);
    expect(screen.queryByRole('alert')).toBeNull();
    await user.click(screen.getByLabelText('Signed in as Sara Ahmed'));
    expect(await screen.findByRole('menuitem', { name: 'My profile' })).toBeInTheDocument();
  });
});
