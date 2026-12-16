# Alfred reports: the endpoint

When Alfred can't do something you asked, it tells the Alfred team one short line about the kind of thing ("make a
whatsapp voice call"), so we can decide what to add for everyone. When it refuses a bulk message campaign, it sends a
fixed line with a count only ("refused: bulk messages to people who never wrote (same words to 4)"). You see the exact
line each time, before it goes. Never your words, names or chats. It can't be turned off: it is how we spot anyone
trying to use Alfred for mass spam.

`lib.mjs` is everything the endpoint accepts: exactly `{ install, version, kind, line }`. install is a random id made
once on your Mac. A gap line may only use the words in `words.txt` (the same list Alfred ships), with no numbers, links
or @; an abuse line only the fixed shape. At most a few a day per install. What is kept: those four fields and the date,
no time, no IP address, no request headers. The Alfred team reads them once a week and decides what to build.

Run its tests with `node --test test.mjs`. It is deployed on its own Vercel project; it is not part of the Alfred
package people install.
