# Community Mochis

Teams of Mochis people share, ready to import in Coucou (Mochis › Team › Import, or the
Community section under « Hire a Mochi »). Each file is a `.mochis.json` exported from Coucou.

## Share yours

1. In Coucou, right-click one of your Mochis › Export the team (or Export).
2. Put the file here, named like `my-team.mochis.json` (lowercase, dashes).
3. Add it to `index.json`: its `file`, a `name`, a `description` (`en`, and `fr` if you like),
   your GitHub `author` name and a few `tags`.
4. Run `python3 scripts/community-mochis.py --write` (it fills the count and the faces), then
   `python3 scripts/community-mochis.py` (the check CI runs), and open a pull request.

## The rules

- No secret, token or key, and no path from your computer: the check refuses them.
- No repository: the person who imports a code Mochi picks theirs.
- Nothing autonomous: shared Mochis always ask first. Coucou imports them **off**, and nothing is
  posted, pushed or closed without a click.
- 1 to 12 Mochis per file, instructions of 20 to 8000 characters.
- A Mochi's instructions are read by an AI model: write what it should do, plainly. A file that
  tries to make a Mochi do something its name and description don't say is refused.
