import { COMPETITION_KINDS, COMPETITIONS } from "@/services/scoring/engine";
import { getPlatformSettings } from "@/services/scoring/platformSettings";

export const dynamic = "force-dynamic";
export const metadata = { title: "How scoring works" };

/**
 * Developer Brief v3.0 §7: "Formulas and weights are published so
 * participants know how they are judged." Weights come from the Admin
 * settings in force (ADR-091).
 */
export default async function HowScoringWorksPage() {
  const { settings } = await getPlatformSettings();
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-6 py-16">
      <h1 className="text-3xl font-bold text-primary">How scoring works</h1>
      <p className="mt-4 text-sm leading-6 text-body">
        On PropLink, agents, lead investors, solicitors and co-investors compete for each
        project. Every entry gets a score out of 100, worked out the same way for
        everyone. This page shows exactly how.
      </p>

      <section className="mt-10 space-y-3 text-sm leading-6 text-body">
        <h2 className="text-xl font-semibold text-secondary">
          The rules for every competition
        </h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            Each factor is scored from 0 to 100, multiplied by its weight, and the results
            are added up. The weights add up to 100.
          </li>
          <li>
            The score is a fixed calculation. It is not decided by a person or by AI.
          </li>
          <li>
            Only upheld complaints count against you. A member with an upheld complaint is
            placed behind members with none.
          </li>
          <li>
            You can see your own score and how it was made up. You never see another
            member&apos;s figures.
          </li>
          <li>
            You can appeal your result once, and a PropLink administrator will review it.
            An administrator can override an automatic result and must record the reason.
          </li>
          <li>
            A competition keeps the weights it opened with, even if the weights below
            change later.
          </li>
        </ul>
      </section>

      {COMPETITION_KINDS.map((kind) => (
        <section key={kind} className="mt-10">
          <h2 className="text-xl font-semibold text-secondary">
            {COMPETITIONS[kind].label}
          </h2>
          <table className="mt-4 w-full text-left text-sm text-body">
            <caption className="sr-only">
              Scoring factors and weights for {COMPETITIONS[kind].label}
            </caption>
            <thead>
              <tr className="border-b border-line text-primary">
                <th scope="col" className="py-2 pr-4 font-semibold">
                  Factor
                </th>
                <th scope="col" className="py-2 pr-4 font-semibold">
                  Weight
                </th>
                <th scope="col" className="py-2 font-semibold">
                  How it is scored
                </th>
              </tr>
            </thead>
            <tbody>
              {COMPETITIONS[kind].factors.map((factor) => (
                <tr key={factor.key} className="border-b border-line align-top">
                  <th scope="row" className="py-2 pr-4 font-medium text-primary">
                    {factor.label}
                  </th>
                  <td className="py-2 pr-4">{settings.weights[kind][factor.key]}</td>
                  <td className="py-2">{factor.explain}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </main>
  );
}
