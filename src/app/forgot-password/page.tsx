import Link from "next/link";
import { Suspense } from "react";
import { I18nProvider } from "@/components/i18n-context";
import { OtterMark } from "@/components/icons";
import { getSessionUser } from "@/lib/auth";
import { GATE, GATE_BTN, GATE_CARD, GATE_TEXT, GATE_TITLE } from "@/lib/page-chrome";
import { resolveLocale } from "@/lib/locale";
import { translate } from "@/lib/i18n";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default function ForgotPasswordPage(props: Props) {
  return (
    <Suspense fallback={<div className={GATE} />}>
      <RecoveryInstructions {...props} />
    </Suspense>
  );
}

async function RecoveryInstructions({ searchParams }: Props) {
  const { invite, add_account: addAccount } = await searchParams;
  const user = await getSessionUser();
  const locale = await resolveLocale(user ?? undefined);
  const t = (message: string) => translate(locale, message);
  const backHref = typeof invite === "string" && /^[A-Za-z0-9-]{4,40}$/.test(invite)
    ? `/login?invite=${encodeURIComponent(invite)}`
    : user && addAccount === "1" ? "/login?add_account=1" : "/login";

  // Deliberately no username input or public reset action. Self-hosted TaCos has
  // no recovery email delivery; an authenticated site admin performs the reset.
  return (
    <I18nProvider locale={locale}>
      <div className={GATE}>
        <div className="app-auth-titlebar" aria-hidden="true" />
        <div className={GATE_CARD}>
          <div className="flex items-center gap-2">
            <OtterMark className="h-7 w-7" />
            <span className="text-body font-semibold">TaCos</span>
          </div>
          <h1 className={GATE_TITLE}>{t("Reset your password")}</h1>
          <p className={`-mt-2 ${GATE_TEXT}`}>
            {t("TaCos does not send password reset emails. Contact your TaCos site administrator through a channel you already know and ask them to reset your password. Do not share your old password.")}
          </p>
          <p className={`-mt-1 ${GATE_TEXT}`}>
            {t("The site administrator can verify your identity and use Admin console → Set a new password. After the reset, sign in again with the new password.")}
          </p>
          <Link href={backHref} className={`mt-1 ${GATE_BTN} !font-normal`}>
            {t("Back to sign in")}
          </Link>
        </div>
      </div>
    </I18nProvider>
  );
}
