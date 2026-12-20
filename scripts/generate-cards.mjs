import { mkdir, writeFile } from "node:fs/promises";

const LOGIN = process.env.GITHUB_USER ?? process.env.GITHUB_REPOSITORY_OWNER;
const TOKEN = process.env.GITHUB_TOKEN;
const OUT_DIR = "cards";

const THEMES = {
  light: {
    background: "#ffffff",
    border: "#d0d7de",
    title: "#1f2328",
    text: "#59636e",
    value: "#1f2328",
    accent: "#0969da",
    track: "#eff2f5",
    heat: ["#ebedf0", "#9be9a8", "#40c463", "#30a14e", "#216e39"],
  },
  dark: {
    background: "#0d1117",
    border: "#30363d",
    title: "#e6edf3",
    text: "#9198a1",
    value: "#e6edf3",
    accent: "#4493f8",
    track: "#21262d",
    heat: ["#161b22", "#0e4429", "#006d32", "#26a641", "#39d353"],
  },
};

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI','Noto Sans',Helvetica,Arial,sans-serif";

async function graphql(query, variables) {
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const body = await response.json();
  if (!response.ok || body.errors) {
    throw new Error(JSON.stringify(body.errors ?? body));
  }
  return body.data;
}

async function fetchProfile(login) {
  const data = await graphql(
    `query($login: String!) {
      user(login: $login) {
        name
        login
        followers { totalCount }
        repositoriesContributedTo(contributionTypes: [COMMIT, PULL_REQUEST, ISSUE], first: 1) { totalCount }
        contributionsCollection {
          totalCommitContributions
          totalPullRequestContributions
          totalIssueContributions
          contributionCalendar {
            totalContributions
            weeks { contributionDays { date contributionCount contributionLevel } }
          }
        }
      }
    }`,
    { login },
  );
  return data.user;
}

async function fetchRepositories(login) {
  const repositories = [];
  let cursor = null;
  do {
    const data = await graphql(
      `query($login: String!, $cursor: String) {
        user(login: $login) {
          repositories(ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC, first: 100, after: $cursor) {
            pageInfo { hasNextPage endCursor }
            nodes {
              stargazerCount
              languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
                edges { size node { name color } }
              }
            }
          }
        }
      }`,
      { login, cursor },
    );
    const page = data.user.repositories;
    repositories.push(...page.nodes);
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (cursor);
  return repositories;
}

function topLanguages(repositories, limit) {
  const totals = new Map();
  for (const repository of repositories) {
    for (const { size, node } of repository.languages.edges) {
      const entry = totals.get(node.name) ?? { name: node.name, color: node.color ?? "#8b949e", size: 0 };
      entry.size += size;
      totals.set(node.name, entry);
    }
  }
  const sorted = [...totals.values()].sort((a, b) => b.size - a.size).slice(0, limit);
  const sum = sorted.reduce((total, language) => total + language.size, 0);
  return sorted.map((language) => ({ ...language, percent: (language.size / sum) * 100 }));
}

function streaks(days) {
  const today = new Date().toISOString().slice(0, 10);
  let longest = 0;
  let running = 0;
  for (const day of days) {
    running = day.contributionCount > 0 ? running + 1 : 0;
    longest = Math.max(longest, running);
  }
  let index = days.length - 1;
  if (days[index]?.date === today && days[index].contributionCount === 0) {
    index -= 1;
  }
  let current = 0;
  while (index >= 0 && days[index].contributionCount > 0) {
    current += 1;
    index -= 1;
  }
  return { current, longest };
}

function escapeXml(text) {
  return String(text).replace(/[<>&"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function formatNumber(value) {
  return value >= 1000 ? `${(value / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(value);
}

function card({ width, height, title, theme, body }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(title)}">
  <style>
    text { font-family: ${FONT}; }
    .title { font-size: 16px; font-weight: 600; fill: ${theme.title}; }
    .label { font-size: 13px; fill: ${theme.text}; }
    .value { font-size: 13px; font-weight: 600; fill: ${theme.value}; }
    .small { font-size: 10px; fill: ${theme.text}; }
  </style>
  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="8" fill="${theme.background}" stroke="${theme.border}"/>
  <text x="25" y="36" class="title">${escapeXml(title)}</text>
  ${body}
</svg>
`;
}

function statsCard(profile, stars, repositoryCount, theme) {
  const collection = profile.contributionsCollection;
  const rows = [
    ["Total stars", stars],
    ["Commits (last year)", collection.totalCommitContributions],
    ["Pull requests", collection.totalPullRequestContributions],
    ["Issues", collection.totalIssueContributions],
    ["Contributed to", profile.repositoriesContributedTo.totalCount],
    ["Public repositories", repositoryCount],
  ];
  const body = rows
    .map(([label, value], index) => {
      const x = index < 3 ? 25 : 235;
      const y = 76 + (index % 3) * 34;
      return `<text x="${x}" y="${y}" class="label">${label}</text>
  <text x="${x + 190}" y="${y}" class="value" text-anchor="end">${formatNumber(value)}</text>`;
    })
    .join("\n  ");
  const name = profile.name ?? profile.login;
  return card({ width: 450, height: 170, title: `${name}'s GitHub stats`, theme, body });
}

function languagesCard(languages, theme) {
  const barWidth = 400;
  let offset = 25;
  const segments = languages
    .map((language) => {
      const width = (language.percent / 100) * barWidth;
      const segment = `<rect x="${offset}" y="54" width="${width}" height="8" fill="${language.color}"/>`;
      offset += width;
      return segment;
    })
    .join("");
  const legend = languages
    .map((language, index) => {
      const x = index < 3 ? 25 : 235;
      const y = 92 + (index % 3) * 26;
      return `<circle cx="${x + 5}" cy="${y - 4}" r="5" fill="${language.color}"/>
  <text x="${x + 18}" y="${y}" class="label">${escapeXml(language.name)}</text>
  <text x="${x + 190}" y="${y}" class="value" text-anchor="end">${language.percent.toFixed(1)}%</text>`;
    })
    .join("\n  ");
  const body = `<clipPath id="bar"><rect x="25" y="54" width="${barWidth}" height="8" rx="4"/></clipPath>
  <rect x="25" y="54" width="${barWidth}" height="8" rx="4" fill="${theme.track}"/>
  <g clip-path="url(#bar)">${segments}</g>
  ${legend}`;
  return card({ width: 450, height: 170, title: "Most used languages", theme, body });
}

const HEAT_LEVELS = ["NONE", "FIRST_QUARTILE", "SECOND_QUARTILE", "THIRD_QUARTILE", "FOURTH_QUARTILE"];

function contributionsCard(profile, theme) {
  const calendar = profile.contributionsCollection.contributionCalendar;
  const days = calendar.weeks.flatMap((week) => week.contributionDays);
  const { current, longest } = streaks(days);
  const cell = 11;
  const gap = 3;
  const left = 25;
  const top = 92;
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  const weekX = (weekIndex) => left + weekIndex * (cell + gap);
  const monthStarts = [];
  calendar.weeks.forEach((week, weekIndex) => {
    const month = new Date(week.contributionDays[0].date).getUTCMonth();
    if (monthStarts.at(-1)?.month !== month) {
      monthStarts.push({ weekIndex, month });
    }
  });
  const months = monthStarts
    .filter((start, index) => (monthStarts[index + 1]?.weekIndex ?? calendar.weeks.length) - start.weekIndex >= 3)
    .map(({ weekIndex, month }) => `<text x="${weekX(weekIndex)}" y="${top - 8}" class="small">${monthNames[month]}</text>`);

  const cells = [];
  calendar.weeks.forEach((week, weekIndex) => {
    const x = weekX(weekIndex);
    for (const day of week.contributionDays) {
      const weekday = new Date(day.date).getUTCDay();
      const color = theme.heat[HEAT_LEVELS.indexOf(day.contributionLevel)];
      cells.push(
        `<rect x="${x}" y="${top + weekday * (cell + gap)}" width="${cell}" height="${cell}" rx="2" fill="${color}"><title>${day.contributionCount} on ${day.date}</title></rect>`,
      );
    }
  });

  const width = left * 2 + calendar.weeks.length * (cell + gap) - gap;
  const summary = [
    ["Last year", calendar.totalContributions],
    ["Current streak", `${current} ${current === 1 ? "day" : "days"}`],
    ["Longest streak", `${longest} ${longest === 1 ? "day" : "days"}`],
  ]
    .map(([label, value], index) => {
      const x = left + index * 200;
      return `<text x="${x}" y="62" class="label">${label} <tspan class="value">${value}</tspan></text>`;
    })
    .join("\n  ");
  const body = `${summary}
  ${months.join("\n  ")}
  ${cells.join("\n  ")}`;
  return card({ width, height: top + 7 * (cell + gap) + 20, title: "Contributions", theme, body });
}

async function main() {
  if (!LOGIN || !TOKEN) {
    throw new Error("GITHUB_USER (or GITHUB_REPOSITORY_OWNER) and GITHUB_TOKEN must be set");
  }
  const [profile, repositories] = await Promise.all([fetchProfile(LOGIN), fetchRepositories(LOGIN)]);
  const stars = repositories.reduce((total, repository) => total + repository.stargazerCount, 0);
  const languages = topLanguages(repositories, 6);

  await mkdir(OUT_DIR, { recursive: true });
  for (const [name, theme] of Object.entries(THEMES)) {
    await writeFile(`${OUT_DIR}/stats-${name}.svg`, statsCard(profile, stars, repositories.length, theme));
    await writeFile(`${OUT_DIR}/languages-${name}.svg`, languagesCard(languages, theme));
    await writeFile(`${OUT_DIR}/contributions-${name}.svg`, contributionsCard(profile, theme));
  }
  console.log(`Generated cards for ${LOGIN} in ${OUT_DIR}/`);
}

await main();
