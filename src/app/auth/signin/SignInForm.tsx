"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef, useState } from "react";
import { Button, Input, Label, FieldError } from "@/components/ui";
import { requestSignIn, signInWithCode, type CodeState, type SignInState } from "./actions";

/**
 * Asking for a sign-in email, then "Check your email". "Change it" starts again from the top with the address
 * still typed in, so a typo costs one correction rather than a reload. On the invite page the address is the
 * invitation's and cannot be edited into one that would silently get nothing.
 */
export function SignInForm({ next, prefillEmail, lockEmail = false }: { next?: string; prefillEmail?: string; lockEmail?: boolean }) {
  const [round, setRound] = useState(0);
  const [email, setEmail] = useState(prefillEmail);
  return (
    <SignInRound
      key={round}
      next={next}
      email={email}
      lockEmail={lockEmail}
      again={round > 0}
      onChangeAddress={(typed) => {
        setEmail(lockEmail ? prefillEmail : typed);
        setRound((r) => r + 1);
      }}
    />
  );
}

function SignInRound(props: { next?: string; email?: string; lockEmail: boolean; again: boolean; onChangeAddress: (email: string) => void }) {
  const { next, email, lockEmail, again, onChangeAddress } = props;
  const [state, action, pending] = useActionState<SignInState, FormData>(requestSignIn, { status: "idle" });
  useEffect(() => {
    // Back from "Change it": straight into the box, ready to correct.
    if (again) document.getElementById(lockEmail ? "send-again" : "email")?.focus();
  }, [again, lockEmail]);

  if (state.status === "sent") return <CheckYourEmail email={state.email} next={next} onChangeAddress={() => onChangeAddress(state.email)} />;

  const error = state.status === "error" ? state.message : null;
  const shown = state.status === "error" && state.email !== undefined ? state.email : email;
  return (
    <form action={action} className="space-y-4">
      {next && <input type="hidden" name="next" value={next} />}
      <div>
        <Label htmlFor="email">Email address</Label>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          required
          readOnly={lockEmail}
          defaultValue={shown}
          placeholder="you@example.com"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "email-error" : undefined}
          className="text-lg h-12"
        />
        <FieldError id="email-error">{error}</FieldError>
      </div>
      <Button id="send-again" type="submit" size="lg" disabled={pending} className="w-full">
        {pending ? "Sending…" : "Email me a sign-in link"}
      </Button>
    </form>
  );
}

function CheckYourEmail({ email, next, onChangeAddress }: { email: string; next?: string; onChangeAddress: () => void }) {
  const [state, action, pending] = useActionState<CodeState, FormData>(signInWithCode, { status: "idle" });
  const heading = useRef<HTMLHeadingElement>(null);
  // The button that was pressed has gone: put the reader on the news instead, so a screen reader says it.
  useEffect(() => heading.current?.focus(), []);
  const error = state.status === "error" ? state.message : null;

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <h2 ref={heading} tabIndex={-1} className="font-display text-2xl font-semibold focus:outline-none">
          Check your email
        </h2>
        <div role="status" className="space-y-2">
          <p>We are sending an email to</p>
          <p className="text-xl font-semibold break-all">{email}</p>
        </div>
        <button type="button" onClick={onChangeAddress} className="text-primary underline underline-offset-2 min-h-11 text-base">
          Not right? Change it
        </button>
      </div>

      <form action={action} className="space-y-3 rounded-theme border border-border bg-surface-alt p-4">
        {next && <input type="hidden" name="next" value={next} />}
        <Label htmlFor="code" className="text-base">
          Type the code from the email
        </Label>
        <p id="code-hint" className="text-sm text-muted">
          It is 6 numbers. This signs in the phone or computer you are using now.
        </p>
        <p className="text-sm font-semibold">Never read the code out or send it to anyone. Nobody from the album will ever ask you for it.</p>
        <Input
          id="code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 \-]*"
          maxLength={9}
          required
          placeholder="123 456"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "code-hint code-error" : "code-hint"}
          className="h-14 text-2xl tracking-widest text-center"
        />
        <FieldError id="code-error">{error}</FieldError>
        <Button type="submit" size="lg" disabled={pending} className="w-full">
          {pending ? "Signing in…" : "Sign in with the code"}
        </Button>
      </form>

      <div className="space-y-2 text-muted">
        <p>Or press the link in the email. It signs in whichever phone or computer you open it on.</p>
        <p>The email can take a minute or two. If it is not there, look in your Junk or Spam folder.</p>
        <p>
          Nothing after a few minutes? Check the address above, then{" "}
          <Link href="/guide#getting-in" className="text-primary underline underline-offset-2">
            read the help on signing in
          </Link>
          .
        </p>
      </div>
    </div>
  );
}
