# One permit decision, two pieces of wording

The [temporary restaurant permit](../../../apps/api/src/forms/form-definitions/recipes/apply-for-temporary-restaurant-permit.json) asks whether the permit is for an event. The same answer controls the `event-details` heading and the `event-name` question. Changing the wording must not create a second name field.

| Action | Heading | Question | Value under `event-details.event-name` |
| --- | --- | --- | --- |
| Choose Yes and enter Market Hall | About the event | Name of event | Market Hall |
| Go back and choose No | About the location | Name of location | Market Hall |
| Go back and choose Yes again | About the event | Name of event | Market Hall |

## Run the two sides

- **Forms:** `pnpm --filter @govtech-bb/forms exec playwright test permit-conditional-wording` serves the two questions from the hydrated recipe. It checks the screen, review and outgoing POST for journeys ending in No and Yes. The [API test](../../../apps/api/src/forms/form-definitions/apply-for-temporary-restaurant-permit.spec.ts) checks the values prepared for storage on both branches. Neither test submits a live application.
- **KFS design test:** The [pilot](../../../apps/forms/e2e/kfs-permit-wording-pilot.mjs) evaluates one KFS condition against active answers, selects the heading and label together, and compares them with Forms using the same recipe. The pilot selects the text; the KFS renderer does not. This uses a local `core-runtime` commit that is not on KFS `main`. The Forms suite does not need KFS.

To run the comparison without changing either checkout, use Node 24 and a KFS clone that has the commit:

```sh
kfs=$(mktemp -d)
git -C /path/to/KFS archive 15024c08403df48fc28bb1ace9685bc9d6d7ecd6 | tar -x -C "$kfs"
pnpm exec tsx apps/forms/e2e/kfs-permit-wording-pilot.mjs "$kfs"
```

## What a migration still needs

The [KFS wording spec](https://github.com/govtech-bb/KFS/blob/1022dc519f664d264819e87385f7195cd2ff9800/docs/fields.md#labels-and-step-titles) allows ordered rows on a title or label. An authoring tool could expand one decision into rows on both properties, with the original strings as their fallbacks. At the tested commit, `packages/core/src/definition/schema.ts` still takes strings for both properties. The pilot does not add a new recipe key or a production dependency on its internal matcher.

Keep the wording out of the answers. A [calculated noun](https://github.com/govtech-bb/KFS/blob/1022dc519f664d264819e87385f7195cd2ff9800/docs/submission/answers.md#lists-and-calculations) would add a submitted key just to display “event” or “location”. KFS returns flat `isForEvent` and `eventName` answers; a host sending them to the existing API must preserve the published paths `event-organiser.is-for-event` and `event-details.event-name`.
