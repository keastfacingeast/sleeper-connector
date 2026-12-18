# sleeper-connector
SLEEPER CONNECTOR FOR CLAUDE
============================

What this is: a small program that lets Claude read your Sleeper league
(teams, rosters, records, max points for, trades, picks, matchups, drafts,
player stats, trending pickups). It only reads public Sleeper data. It needs
no password or key, and it can't change anything in your league.

Files:
  api/mcp.js     the connector itself
  package.json   tells the host it's a Node.js project
  README.txt     this file

Your league ID (1312100018441695232) is built in as the default, so Claude
doesn't need it every time. To use another league, ask Claude to use that
league's ID.

STEP 1: Put the files on GitHub (free)
  1. Make an account at github.com.
  2. Click the + at the top right, then "New repository".
  3. Name it sleeper-connector, choose Private, tick "Add a README file",
     and click "Create repository".
  4. Click "Add file", then "Upload files".
  5. Drag in the "api" folder and package.json from this zip (unzip it first).
     Check that the list shows api/mcp.js and package.json.
  6. Click "Commit changes".

STEP 2: Put it online with Vercel (free)
  1. Go to vercel.com and sign up with "Continue with GitHub".
  2. Click "Add New...", then "Project".
  3. Find sleeper-connector and click "Import". If it isn't listed, click the
     option to adjust GitHub app permissions and allow that repository.
  4. Leave every setting as it is and click "Deploy". Wait about a minute.
  5. Click "Continue to Dashboard" and copy the domain under "Domains",
     something like sleeper-connector-abc123.vercel.app.
  6. Test it: open https://YOUR-DOMAIN/api/mcp in your browser. You should
     see: "Sleeper connector is running".
     If Vercel asks you to log in instead: in the project, open Settings,
     then Deployment Protection, turn off "Vercel Authentication", save,
     and try again.

STEP 3: Add it to Claude
  1. In Claude, open Settings, then Connectors.
  2. Choose "Add custom connector".
  3. Name: Sleeper. URL: https://YOUR-DOMAIN/api/mcp
  4. Click Add. On a Team or Enterprise plan, an owner may need to add or
     allow it first.
  5. In a chat, turn the Sleeper connector on from the tools menu and ask,
     for example, "Use Sleeper to show my league's standings and max PF."

Changing anything later: edit api/mcp.js on GitHub (pencil icon), click
"Commit changes", and Vercel updates the live connector by itself.
