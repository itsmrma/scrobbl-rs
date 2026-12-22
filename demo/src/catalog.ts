// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Declarative compact catalog for the demo archive (ticket #337).
 *
 * 42 real artists, ~105 real albums, and ~190 real tracks with realistic
 * durations and release eras. The roster is curated around the required core
 * (BTS at #1 listening weight, Ado at #2, Linkin Park, Bring Me The Horizon,
 * BLACKPINK, LISA, ROSÉ, EXO, LiSA, Aimer, Hatsune Miku, Nightcord at 25:00,
 * plus Vocaloid producers and complementary K-pop / J-pop / rock / metalcore
 * acts). Distinct namesakes (LiSA vs. LISA) are separate artists so the
 * engine exercises namesake handling, and two multi-edition groups
 * (BTS "Dionysus", RADWIMPS "Zenzenzense") pair a single release with the
 * album edition of the same song.
 *
 * Every synthetic artist, album, and track carries `spotifyUrl: null` so no
 * broken external Spotify link can ever render (spec #334). Track lists are
 * curated subsets of the real releases, not full album track listings.
 */

export type AlbumKind =
  "album" | "single" | "ep" | "compilation" | "soundtrack";

export interface CatalogArtist {
  id: string;
  name: string;
  /** Relative listening propensity for the seeded generator (higher = more plays). */
  weight: number;
  spotifyUrl: null;
}

export interface CatalogAlbum {
  id: string;
  name: string;
  artistId: string;
  year: number;
  kind: AlbumKind;
  spotifyUrl: null;
}

export interface CatalogTrack {
  id: string;
  name: string;
  albumId: string;
  artistId: string;
  /** Realistic published duration in milliseconds. */
  durationMs: number;
  /** Relative play propensity inside the artist (1 = standard, up to 4 = monster hit). */
  weight: number;
  spotifyUrl: null;
}

export interface DemoCatalog {
  artists: CatalogArtist[];
  albums: CatalogAlbum[];
  tracks: CatalogTrack[];
  artistById: Map<string, CatalogArtist>;
  albumById: Map<string, CatalogAlbum>;
  trackById: Map<string, CatalogTrack>;
  albumsByArtist: Map<string, CatalogAlbum[]>;
  tracksByArtist: Map<string, CatalogTrack[]>;
  tracksByAlbum: Map<string, CatalogTrack[]>;
}

/** Raw declarative roster: [track name, duration seconds, optional weight]. */
type RawTrack = [string, number] | [string, number, number];

interface RawAlbum {
  name: string;
  year: number;
  kind?: AlbumKind;
  tracks: RawTrack[];
}

interface RawArtist {
  name: string;
  weight: number;
  albums: RawAlbum[];
}

const ALBUM: AlbumKind = "album";
const SINGLE: AlbumKind = "single";

// ---------------------------------------------------------------------------
// The roster. Order is deterministic and drives id assignment; BTS is first
// and Ado second, mirroring their #1/#2 all-time counted ranking.
// ---------------------------------------------------------------------------

const ROSTER: RawArtist[] = [
  {
    name: "BTS",
    weight: 130,
    albums: [
      {
        name: "2 Cool 4 Skool",
        year: 2013,
        kind: SINGLE,
        tracks: [
          ["No More Dream", 227, 2],
          ["We Are Bulletproof Pt.2", 231, 1.5],
        ],
      },
      {
        name: "Wings",
        year: 2016,
        tracks: [["Blood Sweat & Tears", 225, 3]],
      },
      {
        name: "Love Yourself: 承 'Her'",
        year: 2017,
        tracks: [["DNA", 220, 3]],
      },
      {
        name: "Love Yourself: _answer_ 'Answer'",
        year: 2018,
        tracks: [["IDOL", 221, 2.5]],
      },
      {
        name: "Love Yourself: Tear",
        year: 2018,
        tracks: [["Fake Love", 237, 3.5]],
      },
      {
        name: "Be",
        year: 2020,
        tracks: [["Life Goes On", 211, 2.5]],
      },
      {
        name: "MAP OF THE SOUL : 7",
        year: 2020,
        tracks: [
          ["Boy With Luv", 229, 4],
          ["Dionysus", 200, 2.5],
          ["Black Swan", 214, 2],
        ],
      },
      {
        name: "Dionysus",
        year: 2020,
        kind: SINGLE,
        tracks: [["Dionysus", 200, 2.5]],
      },
      {
        name: "Dynamite",
        year: 2020,
        kind: SINGLE,
        tracks: [["Dynamite", 199, 4]],
      },
      {
        name: "Butter",
        year: 2021,
        kind: SINGLE,
        tracks: [["Butter", 184, 3.5]],
      },
      {
        name: "Permission to Dance",
        year: 2021,
        kind: SINGLE,
        tracks: [["Permission to Dance", 186, 2.5]],
      },
    ],
  },
  {
    name: "Ado",
    weight: 115,
    albums: [
      {
        name: "Kyōgen",
        year: 2022,
        tracks: [
          ["Usseewa", 202, 4],
          ["Readymade", 197, 2.5],
          ["Gira Gira", 176, 2.5],
          ["Odo", 216, 3.5],
          ["Yoru no Pierrot", 214, 2],
          ["Aitakute", 235, 1.5],
          ["Ashura-chan", 240, 2.5],
          ["Domestic de Violence", 208, 1.5],
          ["Fireworks", 224, 1.5],
          ["Kagakushu", 214, 1.5],
          ["Motherland", 236, 1.5],
          ["Kokoro to Iu Na no Fukakai", 226, 2],
        ],
      },
      {
        name: "Uta's Songs: One Piece Film Red",
        year: 2022,
        kind: "soundtrack",
        tracks: [
          ["New Genesis", 235, 3.5],
          ["I'm Invincible", 224, 2.5],
          ["Backlight", 216, 2],
          ["Fleeting Lullaby", 240, 1.5],
          ["Tot Musica", 214, 1.5],
          ["The World's Continuation", 253, 1.5],
          ["Where the Wind Blows", 268, 1.5],
          ["Binks' Sake", 274, 1.5],
        ],
      },
      {
        name: "Ado's Utattemita Album",
        year: 2023,
        kind: "compilation",
        tracks: [
          ["Unravel", 240, 2.5],
          ["Buriki no Dance", 216, 1.5],
          ["Crime and Punishment", 233, 1.5],
          ["Dried Flower", 246, 1.5],
          ["God-ish", 205, 2],
          ["Kawaikute Gomen", 176, 1.5],
          ["Kazari ja Nai no yo Namida wa", 250, 1.5],
          ["Villain", 210, 1.5],
          ["Aishite Aishite Aishite", 202, 1.5],
        ],
      },
      {
        name: "Zanmu",
        year: 2024,
        tracks: [
          ["Eien no Akuruhi", 233, 2.5],
          ["Rebellion", 224, 2],
          ["Missing", 218, 1.5],
          ["Chocolat Cadabra", 209, 1.5],
          ["Value", 231, 1.5],
          ["Nukegara", 222, 1.5],
        ],
      },
      {
        name: "Ado's Best Adobum",
        year: 2025,
        kind: "compilation",
        tracks: [
          ["Shoka", 240, 2],
          ["Sakura Biyori and Time Machine", 226, 1.5],
          ["Rockstar", 210, 1.5],
        ],
      },
    ],
  },
  {
    name: "Linkin Park",
    weight: 62,
    albums: [
      {
        name: "Hybrid Theory",
        year: 2000,
        tracks: [
          ["In the End", 216, 4],
          ["One Step Closer", 165, 2.5],
          ["Crawling", 203, 2.5],
          ["Papercut", 187, 2],
        ],
      },
      {
        name: "Meteora",
        year: 2003,
        tracks: [
          ["Faint", 164, 2],
          ["Somewhere I Belong", 210, 2],
        ],
      },
      {
        name: "One More Light",
        year: 2017,
        tracks: [["One More Light", 247, 2.5]],
      },
      {
        name: "What I've Done",
        year: 2007,
        kind: SINGLE,
        tracks: [["What I've Done", 207, 3.5]],
      },
      {
        name: "New Divide",
        year: 2009,
        kind: SINGLE,
        tracks: [["New Divide", 273, 3]],
      },
    ],
  },
  {
    name: "Bring Me The Horizon",
    weight: 58,
    albums: [
      {
        name: "Sempiternal",
        year: 2013,
        tracks: [
          ["Can You Feel My Heart", 225, 3.5],
          ["Throne", 224, 3],
        ],
      },
      {
        name: "Drown",
        year: 2014,
        kind: SINGLE,
        tracks: [["Drown", 226, 2]],
      },
    ],
  },
  {
    name: "BLACKPINK",
    weight: 55,
    albums: [
      {
        name: "DDU-DU DDU-DU",
        year: 2018,
        kind: SINGLE,
        tracks: [["DDU-DU DDU-DU", 207, 3]],
      },
      {
        name: "Kill This Love",
        year: 2019,
        kind: SINGLE,
        tracks: [["Kill This Love", 197, 3]],
      },
      {
        name: "How You Like That",
        year: 2020,
        kind: SINGLE,
        tracks: [["How You Like That", 186, 3.5]],
      },
      {
        name: "Pink Venom",
        year: 2022,
        kind: SINGLE,
        tracks: [["Pink Venom", 175, 2.5]],
      },
    ],
  },
  {
    name: "EXO",
    weight: 50,
    albums: [
      {
        name: "Ko Ko Bop",
        year: 2017,
        kind: SINGLE,
        tracks: [["Ko Ko Bop", 195, 2.5]],
      },
      {
        name: "Love Shot",
        year: 2018,
        kind: SINGLE,
        tracks: [["Love Shot", 203, 2.5]],
      },
    ],
  },
  {
    name: "LiSA",
    weight: 52,
    albums: [
      {
        name: "Crossing Field",
        year: 2012,
        kind: SINGLE,
        tracks: [["Crossing Field", 263, 3]],
      },
      {
        name: "Catch the Moment",
        year: 2017,
        kind: SINGLE,
        tracks: [["Catch the Moment", 264, 2.5]],
      },
      {
        name: "Adamas",
        year: 2018,
        kind: SINGLE,
        tracks: [["Adamas", 236, 2]],
      },
      {
        name: "Gurenge",
        year: 2019,
        kind: SINGLE,
        tracks: [["Gurenge", 247, 4]],
      },
      {
        name: "Homura",
        year: 2020,
        kind: SINGLE,
        tracks: [["Homura", 268, 3.5]],
      },
    ],
  },
  {
    name: "Aimer",
    weight: 48,
    albums: [
      {
        name: "Rokutousei no Yoru",
        year: 2011,
        kind: SINGLE,
        tracks: [["Rokutousei no Yoru", 297, 2.5]],
      },
      {
        name: "Dawn",
        year: 2015,
        tracks: [["Last Stardust", 291, 2]],
      },
      {
        name: "Brave Shine",
        year: 2015,
        kind: SINGLE,
        tracks: [["Brave Shine", 253, 2.5]],
      },
      {
        name: "Daydream",
        year: 2016,
        tracks: [["Kataomoi", 320, 2.5]],
      },
      {
        name: "Ref:rain",
        year: 2018,
        kind: SINGLE,
        tracks: [["Ref:rain", 289, 3]],
      },
      {
        name: "I beg you",
        year: 2019,
        kind: SINGLE,
        tracks: [["I beg you", 268, 3]],
      },
      {
        name: "Torches",
        year: 2019,
        kind: SINGLE,
        tracks: [["Torches", 285, 2]],
      },
      {
        name: "Zankyosanka",
        year: 2021,
        kind: SINGLE,
        tracks: [["Zankyosanka", 245, 3]],
      },
      {
        name: "Deep Down",
        year: 2022,
        kind: SINGLE,
        tracks: [["Deep Down", 232, 2]],
      },
      {
        name: "Escalate",
        year: 2023,
        kind: SINGLE,
        tracks: [["Escalate", 233, 2]],
      },
    ],
  },
  {
    name: "ROSÉ",
    weight: 44,
    albums: [
      {
        name: "On the Street",
        year: 2021,
        kind: SINGLE,
        tracks: [["On the Street", 170, 2]],
      },
      {
        name: "APT.",
        year: 2024,
        kind: SINGLE,
        tracks: [["APT.", 175, 4]],
      },
    ],
  },
  {
    name: "LISA",
    weight: 46,
    albums: [
      {
        name: "LALISA",
        year: 2021,
        kind: SINGLE,
        tracks: [["LALISA", 183, 3]],
      },
      {
        name: "Rockstar",
        year: 2021,
        kind: SINGLE,
        tracks: [["Rockstar", 168, 2]],
      },
    ],
  },
  {
    name: "Hatsune Miku",
    weight: 12,
    albums: [
      {
        name: "Re:Start",
        year: 2017,
        kind: "compilation",
        tracks: [["Unknown Mother-Goose", 268, 2.5]],
      },
    ],
  },
  {
    name: "Nightcord at 25:00",
    weight: 8,
    albums: [
      {
        name: "Soko ni Aru, Hikari.",
        year: 2025,
        kind: SINGLE,
        tracks: [["Soko ni Aru, Hikari.", 258, 2]],
      },
    ],
  },
  {
    name: "ryo (supercell)",
    weight: 30,
    albums: [
      {
        name: "Supercell",
        year: 2009,
        tracks: [
          ["World is Mine", 251, 2.5],
          ["Melt", 274, 2],
        ],
      },
      {
        name: "Kimi no Shiranai Monogatari",
        year: 2009,
        kind: SINGLE,
        tracks: [["Kimi no Shiranai Monogatari", 289, 2]],
      },
      {
        name: "My Dearest",
        year: 2011,
        kind: SINGLE,
        tracks: [["My Dearest", 275, 1.5]],
      },
    ],
  },
  {
    name: "DECO*27",
    weight: 34,
    albums: [
      {
        name: "Ghost",
        year: 2016,
        tracks: [["Ghost Rule", 213, 2.5]],
      },
      {
        name: "Roki",
        year: 2020,
        kind: SINGLE,
        tracks: [["Roki", 211, 3]],
      },
      {
        name: "Mannequin",
        year: 2022,
        tracks: [
          ["The Vampire", 205, 2.5],
          ["Cinderella", 198, 1.5],
          ["Animal", 216, 1.5],
          ["Stickybug II", 202, 1.5],
        ],
      },
      {
        name: "Transform",
        year: 2024,
        tracks: [
          ["Rabbit Hole", 214, 2],
          ["Blue Planet", 226, 1.5],
          ["Rookie", 208, 1.5],
          ["Salamander", 219, 1.5],
          ["Chimera", 222, 1.5],
          ["Mannequin", 217, 1.5],
          ["Volt Tackle", 209, 1.5],
          ["Sad Girl Sex", 223, 1.5],
          ["Monitoring", 212, 1.5],
        ],
      },
    ],
  },
  {
    name: "wowaka",
    weight: 26,
    albums: [
      {
        name: "Unhappy Refrain",
        year: 2011,
        tracks: [
          ["Rolling Girl", 233, 2.5],
          ["Unhappy Refrain", 251, 1.5],
          ["Two-Faced Lovers", 226, 1.5],
          ["World's End Dancehall", 245, 2],
        ],
      },
    ],
  },
  {
    name: "TWICE",
    weight: 40,
    albums: [
      {
        name: "Cheer Up",
        year: 2016,
        kind: SINGLE,
        tracks: [["Cheer Up", 213, 2.5]],
      },
      {
        name: "TT",
        year: 2016,
        kind: SINGLE,
        tracks: [["TT", 201, 2.5]],
      },
    ],
  },
  {
    name: "Stray Kids",
    weight: 42,
    albums: [
      {
        name: "God's Menu",
        year: 2020,
        kind: SINGLE,
        tracks: [["God's Menu", 184, 3]],
      },
      {
        name: "MANIAC",
        year: 2021,
        kind: SINGLE,
        tracks: [["MANIAC", 195, 2.5]],
      },
    ],
  },
  {
    name: "aespa",
    weight: 40,
    albums: [
      {
        name: "Black Mamba",
        year: 2020,
        kind: SINGLE,
        tracks: [["Black Mamba", 184, 2.5]],
      },
      {
        name: "Next Level",
        year: 2021,
        kind: SINGLE,
        tracks: [["Next Level", 188, 3]],
      },
    ],
  },
  {
    name: "NewJeans",
    weight: 36,
    albums: [
      {
        name: "Hype Boy",
        year: 2022,
        kind: SINGLE,
        tracks: [["Hype Boy", 179, 2.5]],
      },
      {
        name: "Ditto",
        year: 2022,
        kind: SINGLE,
        tracks: [["Ditto", 186, 2.5]],
      },
    ],
  },
  {
    name: "SEVENTEEN",
    weight: 32,
    albums: [
      {
        name: "Very Nice",
        year: 2016,
        kind: SINGLE,
        tracks: [["Very Nice", 192, 2]],
      },
    ],
  },
  {
    name: "JENNIE",
    weight: 30,
    albums: [
      {
        name: "SOLO",
        year: 2018,
        kind: SINGLE,
        tracks: [["SOLO", 186, 2.5]],
      },
      {
        name: "You & Me",
        year: 2023,
        kind: SINGLE,
        tracks: [["You & Me", 195, 2]],
      },
    ],
  },
  {
    name: "Agust D",
    weight: 28,
    albums: [
      {
        name: "Daechwita",
        year: 2020,
        kind: SINGLE,
        tracks: [["Daechwita", 202, 2.5]],
      },
    ],
  },
  {
    name: "YOASOBI",
    weight: 44,
    albums: [
      {
        name: "Yasou",
        year: 2019,
        kind: SINGLE,
        tracks: [["Yasou", 252, 3.5]],
      },
      {
        name: "Gunjou",
        year: 2020,
        kind: SINGLE,
        tracks: [["Gunjou", 262, 2.5]],
      },
      {
        name: "Monster",
        year: 2022,
        kind: SINGLE,
        tracks: [["Monster", 281, 2.5]],
      },
      {
        name: "Idol",
        year: 2023,
        kind: SINGLE,
        tracks: [["Idol", 211, 4]],
      },
    ],
  },
  {
    name: "King Gnu",
    weight: 30,
    albums: [
      {
        name: "Diorama",
        year: 2020,
        kind: SINGLE,
        tracks: [["Diorama", 268, 2]],
      },
    ],
  },
  {
    name: "Fujii Kaze",
    weight: 34,
    albums: [
      {
        name: "Shinunoga E-Wa",
        year: 2020,
        kind: SINGLE,
        tracks: [["Shinunoga E-Wa", 211, 3]],
      },
    ],
  },
  {
    name: "Mrs. GREEN APPLE",
    weight: 32,
    albums: [
      {
        name: "Dance Hall",
        year: 2019,
        kind: SINGLE,
        tracks: [["Dance Hall", 233, 2]],
      },
    ],
  },
  {
    name: "Official HIGE DANdism",
    weight: 30,
    albums: [
      {
        name: "Mixed Nut",
        year: 2018,
        kind: SINGLE,
        tracks: [["Mixed Nut", 240, 2]],
      },
    ],
  },
  {
    name: "RADWIMPS",
    weight: 36,
    albums: [
      {
        name: "Your.Name.",
        year: 2016,
        kind: "soundtrack",
        tracks: [
          ["Zenzenzense", 317, 3],
          ["Nandemonaiya", 307, 2.5],
        ],
      },
      {
        name: "Zenzenzense",
        year: 2016,
        kind: SINGLE,
        tracks: [["Zenzenzense", 317, 3]],
      },
    ],
  },
  {
    name: "Kenshi Yonezu",
    weight: 42,
    albums: [
      {
        name: "Lemon",
        year: 2018,
        kind: SINGLE,
        tracks: [["Lemon", 258, 3.5]],
      },
      {
        name: "Pretender",
        year: 2019,
        kind: SINGLE,
        tracks: [["Pretender", 262, 3.5]],
      },
      {
        name: "KICK BACK",
        year: 2022,
        kind: SINGLE,
        tracks: [["KICK BACK", 202, 2.5]],
      },
    ],
  },
  {
    name: "Creepy Nuts",
    weight: 28,
    albums: [
      {
        name: "Creep Show",
        year: 2018,
        tracks: [
          ["Daga Sore de Ii", 226, 1.5],
          ["Abazure", 233, 1.5],
        ],
      },
      {
        name: "Case",
        year: 2021,
        tracks: [
          ["Bareru!", 214, 1.5],
          ["Who Am I", 227, 1.5],
        ],
      },
      {
        name: "Ensemble Play",
        year: 2022,
        tracks: [
          ["Baka Majime", 221, 1.5],
          ["Daten", 218, 1.5],
        ],
      },
      {
        name: "Bling-Bang-Bang-Born",
        year: 2024,
        kind: SINGLE,
        tracks: [["Bling-Bang-Bang-Born", 172, 3]],
      },
    ],
  },
  {
    name: "Imagine Dragons",
    weight: 40,
    albums: [
      {
        name: "Night Visions",
        year: 2012,
        tracks: [
          ["Radioactive", 247, 3.5],
          ["Demons", 230, 2.5],
        ],
      },
      {
        name: "Evolve",
        year: 2017,
        tracks: [["Believer", 204, 3]],
      },
    ],
  },
  {
    name: "My Chemical Romance",
    weight: 34,
    albums: [
      {
        name: "Three Cheers for Sweet Revenge",
        year: 2004,
        tracks: [["I'm Not Okay (I Promise)", 208, 2.5]],
      },
      {
        name: "The Black Parade",
        year: 2006,
        tracks: [["Welcome to the Black Parade", 313, 3.5]],
      },
    ],
  },
  {
    name: "Paramore",
    weight: 32,
    albums: [
      {
        name: "Riot!",
        year: 2007,
        tracks: [["Misery Business", 240, 2.5]],
      },
      {
        name: "Paramore",
        year: 2013,
        tracks: [["Still into You", 226, 2]],
      },
    ],
  },
  {
    name: "Queen",
    weight: 46,
    albums: [
      {
        name: "A Night at the Opera",
        year: 1975,
        tracks: [["Bohemian Rhapsody", 355, 4]],
      },
      {
        name: "News of the World",
        year: 1977,
        tracks: [
          ["We Are the Champions", 180, 3.5],
          ["We Will Rock You", 123, 3],
        ],
      },
      {
        name: "Jazz",
        year: 1978,
        tracks: [["Don't Stop Me Now", 210, 3.5]],
      },
      {
        name: "The Game",
        year: 1980,
        tracks: [["Another One Bites the Dust", 216, 3]],
      },
    ],
  },
  {
    name: "Nirvana",
    weight: 38,
    albums: [
      {
        name: "Nevermind",
        year: 1991,
        tracks: [
          ["Smells Like Teen Spirit", 301, 4],
          ["Come as You Are", 219, 3],
          ["In Bloom", 256, 2],
          ["Lithium", 257, 2],
        ],
      },
      {
        name: "In Utero",
        year: 1993,
        tracks: [["Heart-Shaped Box", 280, 2.5]],
      },
    ],
  },
  {
    name: "Coldplay",
    weight: 40,
    albums: [
      {
        name: "Parachutes",
        year: 2000,
        tracks: [["Yellow", 260, 3]],
      },
      {
        name: "A Rush of Blood to the Head",
        year: 2002,
        tracks: [["The Scientist", 310, 3]],
      },
      {
        name: "X&Y",
        year: 2005,
        tracks: [
          ["Fix You", 295, 3.5],
          ["Speed of Sound", 286, 2],
        ],
      },
      {
        name: "Viva la Vida or Death and All His Friends",
        year: 2008,
        tracks: [["Viva la Vida", 248, 3]],
      },
    ],
  },
  {
    name: "Green Day",
    weight: 36,
    albums: [
      {
        name: "Dookie",
        year: 1994,
        tracks: [
          ["Basket Case", 182, 3],
          ["When I Come Around", 180, 2],
        ],
      },
      {
        name: "American Idiot",
        year: 2004,
        tracks: [
          ["American Idiot", 175, 2.5],
          ["Boulevard of Broken Dreams", 262, 3.5],
          ["Wake Me Up When September Ends", 284, 2.5],
        ],
      },
    ],
  },
  {
    name: "Foo Fighters",
    weight: 30,
    albums: [
      {
        name: "The Colour and the Shape",
        year: 1997,
        tracks: [
          ["Everlong", 250, 3.5],
          ["Monkey Wrench", 230, 2],
          ["My Hero", 295, 2.5],
        ],
      },
      {
        name: "In Your Honor",
        year: 2005,
        tracks: [["Best of You", 260, 2]],
      },
    ],
  },
  {
    name: "OneRepublic",
    weight: 26,
    albums: [
      {
        name: "Dreaming Out Loud",
        year: 2007,
        tracks: [
          ["Apologize", 230, 2.5],
          ["Good Life", 232, 2],
        ],
      },
      {
        name: "Counting Stars",
        year: 2013,
        kind: SINGLE,
        tracks: [["Counting Stars", 258, 3]],
      },
    ],
  },
  {
    name: "Motionless in White",
    weight: 24,
    albums: [
      {
        name: "Disguise",
        year: 2019,
        tracks: [
          ["Disguise", 216, 2],
          ["Brand New Numb", 226, 1.5],
          ["Another Life", 236, 1.5],
          ["Thoughts & Prayers", 244, 1.5],
        ],
      },
      {
        name: "Scoring the End of the World",
        year: 2022,
        tracks: [
          ["Masterpiece", 232, 1.5],
          ["Slaughterhouse", 219, 1.5],
          ["Scoring the End of the World", 241, 1.5],
          ["Cyberhex", 210, 1.5],
        ],
      },
    ],
  },
  {
    name: "Beartooth",
    weight: 22,
    albums: [
      {
        name: "Disease",
        year: 2018,
        tracks: [
          ["Disease", 208, 2],
          ["Infection", 216, 1.5],
          ["Greatness or Death", 199, 1.5],
          ["Fire", 213, 1.5],
          ["You Never Know", 226, 1.5],
          ["Bad Listener", 205, 1.5],
          ["Afterall", 231, 1.5],
          ["Manipulation", 219, 1.5],
          ["Enemy", 224, 1.5],
          ["Believe", 211, 1.5],
          ["Used and Abused", 228, 1.5],
          ["Clever", 206, 1.5],
        ],
      },
    ],
  },
  {
    name: "Bad Omens",
    weight: 24,
    albums: [
      {
        name: "The Death of Peace of Mind",
        year: 2022,
        tracks: [
          ["The Death of Peace of Mind", 213, 2.5],
          ["Just Pretend", 221, 2],
          ["Artificial Suicide", 236, 1.5],
          ["What Do You Want from Me?", 249, 1.5],
          ["Concrete Jungle", 226, 1.5],
          ["Like a Villain", 219, 1.5],
          ["Nowhere to Go", 224, 1.5],
          ["Take Me First", 218, 1.5],
          ["What It Cost", 229, 1.5],
          ["Bad Decisions", 216, 1.5],
          ["The Grey", 233, 1.5],
          ["Who Are You?", 221, 1.5],
          ["Somebody Else.", 227, 1.5],
          ["IDWT$", 214, 1.5],
          ["Miracle", 238, 1.5],
        ],
      },
    ],
  },
];

// ---------------------------------------------------------------------------
// Deterministic id assignment. Slugs preserve case so the namesakes LiSA and
// LISA stay distinct; non-alphanumeric runs collapse to a single hyphen.
// ---------------------------------------------------------------------------

function slug(name: string): string {
  return name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function uniqueId(prefix: string, base: string, used: Set<string>): string {
  let candidate = `${prefix}-${base}`;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${prefix}-${base}-${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

function buildCatalog(roster: RawArtist[]): DemoCatalog {
  const artists: CatalogArtist[] = [];
  const albums: CatalogAlbum[] = [];
  const tracks: CatalogTrack[] = [];
  // One shared namespace keeps every generated id unique across the three
  // prefixes (artist ids, album ids, track ids).
  const usedIds = new Set<string>();
  const albumsByArtist = new Map<string, CatalogAlbum[]>();
  const tracksByArtist = new Map<string, CatalogTrack[]>();
  const tracksByAlbum = new Map<string, CatalogTrack[]>();

  for (const rawArtist of roster) {
    const artistId = uniqueId("ar", slug(rawArtist.name), usedIds);
    artists.push({
      id: artistId,
      name: rawArtist.name,
      weight: rawArtist.weight,
      spotifyUrl: null,
    });
    const artistAlbums: CatalogAlbum[] = [];
    const artistTracks: CatalogTrack[] = [];
    for (const rawAlbum of rawArtist.albums) {
      const albumId = uniqueId(
        "al",
        `${slug(rawArtist.name)}-${slug(rawAlbum.name)}`,
        usedIds,
      );
      const album: CatalogAlbum = {
        id: albumId,
        name: rawAlbum.name,
        artistId,
        year: rawAlbum.year,
        kind: rawAlbum.kind ?? ALBUM,
        spotifyUrl: null,
      };
      albums.push(album);
      artistAlbums.push(album);
      const albumTracks: CatalogTrack[] = [];
      for (const rawTrack of rawAlbum.tracks) {
        const [trackName, seconds, weight] = rawTrack;
        const track: CatalogTrack = {
          id: uniqueId(
            "tr",
            `${slug(rawArtist.name)}-${slug(rawAlbum.name)}-${slug(trackName)}`,
            usedIds,
          ),
          name: trackName,
          albumId,
          artistId,
          durationMs: Math.max(1, Math.round(seconds * 1000)),
          weight: weight ?? 1,
          spotifyUrl: null,
        };
        tracks.push(track);
        albumTracks.push(track);
        artistTracks.push(track);
      }
      tracksByAlbum.set(albumId, albumTracks);
    }
    albumsByArtist.set(artistId, artistAlbums);
    tracksByArtist.set(artistId, artistTracks);
  }

  const artistById = new Map(artists.map((item) => [item.id, item]));
  const albumById = new Map(albums.map((item) => [item.id, item]));
  const trackById = new Map(tracks.map((item) => [item.id, item]));

  return {
    artists,
    albums,
    tracks,
    artistById,
    albumById,
    trackById,
    albumsByArtist,
    tracksByArtist,
    tracksByAlbum,
  };
}

export const CATALOG: DemoCatalog = buildCatalog(ROSTER);
