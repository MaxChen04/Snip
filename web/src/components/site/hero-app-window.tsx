// Ported from the Wonder prototype "Snip Hero App Window coded". Sample data and sprite atlases live in public/site.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"

// Layout effects measure real DOM boxes; during prerendering there is none, so
// they degrade to passive effects instead of warning about SSR.
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect

const ATLAS = "/site/atlas.webp"
const SHEET: { w: number; h: number; r: Record<string, number[]> } = {"w":1920,"h":2864,"r":{"m-s0":[0,0,480,233],"m-s1":[480,0,480,91],"m-s2":[960,0,480,267],"m-s3":[1440,0,480,752],"m-s4":[480,91,480,288],"m-s5":[0,233,480,171],"m-s6":[960,267,480,289],"v-s0":[480,379,480,21],"v-s1":[480,400,480,348],"v-s2":[0,404,480,291],"v-s3":[960,556,480,291],"v-s4":[0,695,480,206],"v-s5":[480,748,480,285],"v-s6":[1440,752,480,282],"l-home":[960,847,480,600],"l-customers":[0,901,480,600],"l-pricing":[480,1033,480,600],"l-about":[1440,1034,480,600],"l-enterprise":[960,1447,480,600],"l-now":[0,1501,480,600],"l-contact":[480,1633,480,531],"l-docs":[1440,1634,480,436],"l-intake":[960,2047,480,600],"l-plan":[1440,2070,480,600],"m-page":[0,2101,480,600],"v-page":[480,2164,480,600],"fav-linear":[960,2764,64,64],"fav-mistral":[1024,2764,64,64],"fav-vercel":[1088,2764,64,64]}}
const ATLAS2 = "/site/atlas-sections.webp"
const SHEET2: { w: number; h: number; r: Record<string, number[]> } = {"w":1920,"h":2983,"r":{"ls-0-0":[0,0,320,313],"ls-0-1":[320,0,320,80],"ls-0-2":[640,0,320,211],"ls-0-3":[960,0,320,275],"ls-0-4":[1280,0,320,275],"ls-0-5":[1600,0,320,276],"ls-0-6":[320,80,320,307],"ls-0-7":[640,211,320,129],"ls-0-8":[960,275,320,175],"ls-0-9":[1280,275,320,100],"ls-0-10":[1600,276,320,116],"ls-1-0":[0,313,320,80],"ls-1-1":[640,340,320,164],"ls-1-2":[1280,375,320,80],"ls-1-3":[320,387,320,165],"ls-1-4":[1600,392,320,80],"ls-1-5":[0,393,320,286],"ls-1-6":[960,450,320,100],"ls-1-7":[1280,455,320,116],"ls-2-0":[1600,472,320,235],"ls-2-1":[640,504,320,80],"ls-2-2":[960,550,320,80],"ls-2-3":[320,552,320,80],"ls-2-4":[1280,571,320,80],"ls-2-5":[640,584,320,80],"ls-2-6":[960,630,320,80],"ls-2-7":[320,632,320,80],"ls-2-8":[1280,651,320,80],"ls-2-9":[640,664,320,80],"ls-2-10":[0,679,320,80],"ls-2-12":[1600,707,320,80],"ls-2-13":[960,710,320,80],"ls-2-14":[320,712,320,80],"ls-2-15":[1280,731,320,80],"ls-2-16":[640,744,320,80],"ls-2-17":[0,759,320,80],"ls-2-18":[1600,787,320,80],"ls-2-19":[960,790,320,80],"ls-2-20":[320,792,320,80],"ls-2-21":[1280,811,320,100],"ls-2-22":[640,824,320,116],"ls-3-0":[0,839,320,116],"ls-3-1":[1600,867,320,168],"ls-3-2":[960,870,320,176],"ls-3-3":[320,872,320,244],"ls-3-4":[1280,911,320,433],"ls-3-5":[640,940,320,320],"ls-3-6":[0,955,320,100],"ls-3-7":[1600,1035,320,116],"ls-4-0":[960,1046,320,339],"ls-4-1":[0,1055,320,86],"ls-4-2":[320,1116,320,155],"ls-4-3":[0,1141,320,252],"ls-4-4":[1600,1151,320,372],"ls-4-5":[640,1260,320,102],"ls-4-6":[320,1271,320,220],"ls-4-7":[1280,1344,320,157],"ls-4-8":[640,1362,320,116],"ls-6-0":[960,1385,320,80],"ls-6-1":[0,1393,320,223],"ls-6-2":[960,1465,320,120],"ls-6-3":[640,1478,320,235],"ls-6-4":[320,1491,320,141],"ls-6-5":[1280,1501,320,219],"ls-6-6":[1600,1523,320,226],"ls-6-7":[960,1585,320,80],"ls-6-8":[0,1616,320,100],"ls-6-9":[320,1632,320,119],"ls-7-0":[960,1665,320,238],"ls-7-1":[640,1713,320,116],"ls-8-0":[0,1716,320,80],"ls-8-1":[1280,1720,320,86],"ls-8-2":[1600,1749,320,152],"ls-9-0":[320,1751,320,216],"ls-9-1":[0,1796,320,276],"ls-9-2":[1280,1806,320,322],"ls-9-3":[640,1829,320,276],"ls-9-4":[1600,1901,320,294],"ls-9-5":[960,1903,320,322],"ls-9-6":[320,1967,320,367],"ls-9-7":[0,2072,320,82],"ls-9-8":[640,2105,320,175],"ls-9-9":[1280,2128,320,100],"ls-9-10":[0,2154,320,116],"ls-10-0":[1600,2195,320,216],"ls-10-1":[960,2225,320,276],"ls-10-2":[1280,2228,320,294],"ls-10-3":[0,2270,320,328],"ls-10-4":[640,2280,320,437],"ls-10-5":[320,2334,320,318],"ls-10-6":[1600,2411,320,465],"ls-10-7":[960,2501,320,482],"ls-10-8":[1280,2522,320,82],"ls-10-9":[0,2598,320,175],"ls-10-10":[1280,2604,320,100],"ls-10-11":[320,2652,320,116]}}
const FAR: { tiles: (string | number)[][]; discs: number[][]; overview: number[] } = {"tiles":[["ls-6-1",559.5,-296,167.3,0],["ls-8-1",559.5,-164.1,64.5,0],["ls-9-5",559.5,4.8,241.3,0],["ls-10-5",559.5,260.6,238.2,0],["ls-2-3",815.5,-776.6,60,0],["l-about",815.5,-580.6,300,0],["ls-3-6",815.5,-376.9,75.3,0],["ls-4-1",815.5,-290.9,64.7,0],["l-contact",815.5,-109.8,265.5,0],["ls-7-0",815.5,128,178.2,0],["ls-9-7",815.5,263.7,61.2,0],["ls-9-8",815.5,375.9,131.3,0],["ls-10-6",815.5,632.1,349,0],["ls-0-7",1071.5,-968.1,97,0],["ls-0-9",1071.5,-865.9,75.3,0],["ls-1-2",1071.5,-782.2,60,0],["ls-1-6",1071.5,-698.6,75.3,0],["ls-2-1",1071.5,-614.9,60,0],["ls-2-6",1071.5,-538.9,60,0],["ls-2-12",1071.5,-462.9,60,0],["l-enterprise",1071.5,-266.9,300,0],["ls-4-3",1071.5,-6.2,189.3,0],["ls-6-4",1071.5,157.2,105.5,0],["ls-7-1",1071.5,269.6,87.3,0],["ls-9-1",1071.5,432.6,206.7,0],["ls-9-10",1071.5,595.6,87.3,0],["ls-10-7",1071.5,835.9,361.3,0],["ls-0-1",1327.5,-1009.8,60,0],["ls-0-3",1327.5,-860.8,206,0],["l-customers",1327.5,-591.8,300,0],["ls-2-2",1327.5,-395.8,60,0],["ls-2-7",1327.5,-319.8,60,0],["ls-2-13",1327.5,-243.8,60,0],["ls-2-18",1327.5,-167.8,60,0],["ls-3-1",1327.5,-58.8,126,0],["ls-3-7",1327.5,63.9,87.3,0],["ls-4-4",1327.5,263.2,279.2,0],["ls-6-9",1327.5,463.5,89.5,0],["ls-9-0",1327.5,605.3,162.2,0],["ls-9-9",1327.5,740.1,75.3,0],["ls-10-3",1327.5,916.8,246,0],["l-home",1583.5,-988.6,300,0],["ls-0-6",1583.5,-707.5,230.2,0],["ls-1-4",1583.5,-546.4,60,0],["l-pricing",1583.5,-350.4,300,0],["ls-2-20",1583.5,-154.4,60,0],["ls-3-3",1583.5,-17,182.8,0],["ls-4-2",1583.5,148.5,116.2,0],["ls-4-6",1583.5,305.1,165,0],["ls-6-8",1583.5,441.3,75.3,0],["l-intake",1583.5,644.9,300,0],["ls-10-4",1583.5,974.8,327.7,0],["ls-0-0",1839.5,-977.7,234.5,0],["ls-0-4",1839.5,-741.2,206.5,0],["ls-0-10",1839.5,-578.3,87.3,0],["ls-1-5",1839.5,-411.2,214.7,0],["ls-2-9",1839.5,-257.9,60,0],["ls-2-15",1839.5,-181.9,60,0],["ls-2-21",1839.5,-98.3,75.3,0],["l-now",1839.5,105.4,300,0],["ls-4-7",1839.5,330.2,117.7,0],["l-docs",1839.5,514.2,218.2,0],["ls-9-6",1839.5,776.8,275,0],["ls-10-8",1839.5,960.9,61.3,0],["ls-10-11",1839.5,1051.2,87.3,0],["ls-0-2",2095.5,-947.6,158.3,0],["ls-0-5",2095.5,-748.9,207,0],["ls-1-1",2095.5,-567.8,123.3,0],["ls-1-7",2095.5,-446.4,87.3,0],["ls-2-5",2095.5,-356.8,60,0],["ls-2-10",2095.5,-280.8,60,0],["ls-2-17",2095.5,-204.8,60,0],["ls-3-0",2095.5,-115.4,86.7,0],["ls-3-5",2095.5,63.8,239.8,0],["ls-4-5",2095.5,238,76.5,0],["ls-6-0",2095.5,322.2,60,0],["ls-6-5",2095.5,450.3,164.2,0],["ls-9-2",2095.5,669.3,241.8,0],["ls-10-2",2095.5,916.5,220.5,0],["ls-0-8",2351.5,-837.7,131.3,0],["ls-1-0",2351.5,-726,60,0],["ls-1-3",2351.5,-618.2,123.5,0],["ls-2-0",2351.5,-452.5,176,0],["ls-2-16",2351.5,-318.5,60,0],["ls-2-22",2351.5,-228.8,87.3,0],["ls-3-4",2351.5,-6.8,324.7,0],["ls-4-8",2351.5,215.2,87.3,0],["ls-6-6",2351.5,359.5,169.3,0],["ls-9-4",2351.5,570.4,220.5,0],["ls-10-1",2351.5,800,206.7,0],["ls-2-4",2607.5,-715.8,60,0],["ls-2-8",2607.5,-639.8,60,0],["ls-2-14",2607.5,-563.8,60,0],["ls-2-19",2607.5,-487.8,60,0],["ls-3-2",2607.5,-375.7,132.2,0],["ls-4-0",2607.5,-166.6,254,0],["ls-6-3",2607.5,64.6,176.3,0],["ls-8-2",2607.5,225.6,113.7,0],["l-plan",2607.5,448.4,300,0],["ls-10-9",2607.5,680.1,131.3,0],["ls-6-2",2863.5,-322.1,90.3,0],["ls-6-7",2863.5,-230.9,60,0],["ls-8-0",2863.5,-154.9,60,0],["ls-9-3",2863.5,-5.6,206.7,0],["ls-10-0",2863.5,194.8,162.2,0],["ls-10-10",2863.5,329.6,75.3,0],["m-s0",-1075,-655.3,116.7,1],["m-s4",-1075,-508.9,144.2,1],["m-s6",-1075,-348.5,144.5,1],["m-page",-819,-691,300,1],["m-s3",-819,-337,376,1],["m-s1",-563,-620.5,60,1],["m-s2",-563,-507.8,133.3,1],["m-s5",-563,-382.3,85.7,1],["v-s0",-1075,321.3,60,2],["v-s2",-1075,440.1,145.5,2],["v-s5",-1075,600,142.3,2],["v-page",-819,322.1,300,2],["v-s3",-819,560.7,145.3,2],["v-s6",-819,719.9,141,2],["v-s1",-563,421.8,174,2],["v-s4",-563,576.2,102.8,2]],"discs":[[1711.5,0,1327.5],[-819,-495,435],[-819,481.2,421.2]],"overview":[894.2,0,0.25]}
const SEC: Record<string, string> = {"ls-0-0":"/ The product development system for teams and agents","ls-0-1":"/ Section 2","ls-0-2":"/ A new species of product tool. Purpose-built for modern team","ls-0-3":"/ Intake and integrations","ls-0-4":"/ Planning and monitoring","ls-0-5":"/ AI and automations","ls-0-6":"/ Build, review, and ship","ls-0-7":"/ Changelog","ls-0-8":"/ customers","ls-0-9":"/ Built for the future. Available today.","ls-0-10":"/ Footer","ls-1-0":"/customers Header","ls-1-1":"/customers Hero","ls-1-2":"/customers Section 3","ls-1-3":"/customers Section 4","ls-1-4":"/customers Section 5","ls-1-5":"/customers customers table","ls-1-6":"/customers Built for the future. Available today.","ls-1-7":"/customers Footer","ls-2-0":"/pricing Pricing","ls-2-1":"/pricing Section 2","ls-2-2":"/pricing Section 3","ls-2-3":"/pricing Section 4","ls-2-4":"/pricing Section 5","ls-2-5":"/pricing Section 6","ls-2-6":"/pricing Section 7","ls-2-7":"/pricing Section 8","ls-2-8":"/pricing Section 9","ls-2-9":"/pricing Section 10","ls-2-10":"/pricing Section 11","ls-2-12":"/pricing Section 13","ls-2-13":"/pricing Section 14","ls-2-14":"/pricing Section 15","ls-2-15":"/pricing Section 16","ls-2-16":"/pricing Section 17","ls-2-17":"/pricing Section 18","ls-2-18":"/pricing Section 19","ls-2-19":"/pricing Section 20","ls-2-20":"/pricing Section 21","ls-2-21":"/pricing Built for the future. Available today.","ls-2-22":"/pricing Footer","ls-3-0":"/about Building tools for the next era of product development","ls-3-1":"/about Section 2","ls-3-2":"/about A new species of product tool","ls-3-3":"/about Meet the team behind Linear","ls-3-4":"/about Section 5","ls-3-5":"/about Backed by the best","ls-3-6":"/about Built for the future. Available today.","ls-3-7":"/about Footer","ls-4-0":"/enterprise An AI product system for modern enterprises","ls-4-1":"/enterprise Section 2","ls-4-2":"/enterprise AI is changing how products get built","ls-4-3":"/enterprise Why enterprise teams switch to Linear","ls-4-4":"/enterprise Move at the speed of AI without losing control","ls-4-5":"/enterprise Migrate","ls-4-6":"/enterprise Section 7","ls-4-7":"/enterprise Contact sales","ls-4-8":"/enterprise Footer","ls-6-0":"/now Header","ls-6-1":"/now Code review at Linear","ls-6-2":"/now Changelog","ls-6-3":"/now The coding agent behind 75% of Ramp’s merged PRs","ls-6-4":"/now Press","ls-6-5":"/now How we built Linear Agent","ls-6-6":"/now Archive","ls-6-7":"/now Section 8","ls-6-8":"/now Built for the future. Available today.","ls-6-9":"/now Footer","ls-7-0":"/contact How can we help?","ls-7-1":"/contact Footer","ls-8-0":"/docs Header","ls-8-1":"/docs Popular","ls-8-2":"/docs Explore Linear","ls-9-0":"/intake Header","ls-9-1":"/intake Issue intake, fully automated","ls-9-2":"/intake From intent to PR with a single command","ls-9-3":"/intake Manage incoming work with Triage","ls-9-4":"/intake Find duplicates before they slow you down","ls-9-5":"/intake Build what customers actually want","ls-9-6":"/intake Manage internal workplace requests","ls-9-7":"/intake Section 8","ls-9-8":"/intake customers","ls-9-9":"/intake Built for the future. Available today.","ls-9-10":"/intake Footer","ls-10-0":"/plan Header","ls-10-1":"/plan Manage projects end-to-end","ls-10-2":"/plan Milestones and dependencies","ls-10-3":"/plan Shape your product ideas","ls-10-4":"/plan Coordinate strategic product initiatives","ls-10-5":"/plan Map out your product journey","ls-10-6":"/plan Keep a pulse on product progress","ls-10-7":"/plan Data to enhance your intuition","ls-10-8":"/plan Section 9","ls-10-9":"/plan customers","ls-10-10":"/plan Built for the future. Available today.","ls-10-11":"/plan Footer"}
const IC: Record<string, (string | Record<string, string>)[][]> = {"search":[["path",{"d":"M17 17L21 21"}],["path",{"d":"M19 11C19 6.58 15.42 3 11 3C6.58 3 3 6.58 3 11C3 15.42 6.58 19 11 19C15.42 19 19 15.42 19 11Z"}]],"mcp":[["path",{"d":"M3.5 11.75L11.67 3.58C12.78 2.47 14.57 2.47 15.67 3.58C16.78 4.68 16.78 6.47 15.67 7.58M15.67 7.58L9.5 13.75M15.67 7.58C16.78 6.47 18.57 6.47 19.67 7.58C20.78 8.68 20.78 10.47 19.67 11.58L12.71 18.54C12.32 18.93 12.32 19.57 12.71 19.96L14 21.25"}],["path",{"d":"M17.5 9.75L11.33 15.92C10.22 17.03 8.43 17.03 7.33 15.92C6.22 14.82 6.22 13.03 7.33 11.92L13.5 5.75"}]],"plus":[["path",{"d":"M12 4V20"}],["path",{"d":"M20 12L4 12"}]],"grid":[["path",{"d":"M3.89 9.66C4.39 10 5.1 10 6.5 10C7.9 10 8.61 10 9.11 9.66C9.33 9.52 9.52 9.33 9.66 9.11C10 8.61 10 7.9 10 6.5C10 5.1 10 4.39 9.66 3.89C9.52 3.67 9.33 3.48 9.11 3.34C8.61 3 7.9 3 6.5 3C5.1 3 4.39 3 3.89 3.34C3.67 3.48 3.48 3.67 3.34 3.89C3 4.39 3 5.1 3 6.5C3 7.9 3 8.61 3.34 9.11C3.48 9.33 3.67 9.52 3.89 9.66Z"}],["path",{"d":"M14.89 9.66C15.39 10 16.1 10 17.5 10C18.9 10 19.61 10 20.11 9.66C20.33 9.52 20.52 9.33 20.66 9.11C21 8.61 21 7.9 21 6.5C21 5.1 21 4.39 20.66 3.89C20.52 3.67 20.33 3.48 20.11 3.34C19.61 3 18.9 3 17.5 3C16.1 3 15.39 3 14.89 3.34C14.67 3.48 14.48 3.67 14.34 3.89C14 4.39 14 5.1 14 6.5C14 7.9 14 8.61 14.34 9.11C14.48 9.33 14.67 9.52 14.89 9.66Z"}],["path",{"d":"M3.89 20.66C4.39 21 5.1 21 6.5 21C7.9 21 8.61 21 9.11 20.66C9.33 20.52 9.52 20.33 9.66 20.11C10 19.61 10 18.9 10 17.5C10 16.1 10 15.39 9.66 14.89C9.52 14.67 9.33 14.48 9.11 14.34C8.61 14 7.9 14 6.5 14C5.1 14 4.39 14 3.89 14.34C3.67 14.48 3.48 14.67 3.34 14.89C3 15.39 3 16.1 3 17.5C3 18.9 3 19.61 3.34 20.11C3.48 20.33 3.67 20.52 3.89 20.66Z"}],["path",{"d":"M14.89 20.66C15.39 21 16.1 21 17.5 21C18.9 21 19.61 21 20.11 20.66C20.33 20.52 20.52 20.33 20.66 20.11C21 19.61 21 18.9 21 17.5C21 16.1 21 15.39 20.66 14.89C20.52 14.67 20.33 14.48 20.11 14.34C19.61 14 18.9 14 17.5 14C16.1 14 15.39 14 14.89 14.34C14.67 14.48 14.48 14.67 14.34 14.89C14 15.39 14 16.1 14 17.5C14 18.9 14 19.61 14.34 20.11C14.48 20.33 14.67 20.52 14.89 20.66Z"}]],"globe":[["circle",{"cx":"12","cy":"12","r":"10"}],["path",{"d":"M8 12C8 18 12 22 12 22C12 22 16 18 16 12C16 6 12 2 12 2C12 2 8 6 8 12Z"}],["path",{"d":"M21 15H3"}],["path",{"d":"M21 9H3"}]],"file":[["path",{"d":"M8 7L16 7"}],["path",{"d":"M8 11L12 11"}],["path",{"d":"M13 21.5V21C13 18.17 13 16.76 13.88 15.88C14.76 15 16.17 15 19 15H19.5M20 13.34V10C20 6.23 20 4.34 18.83 3.17C17.66 2 15.77 2 12 2C8.23 2 6.34 2 5.17 3.17C4 4.34 4 6.23 4 10L4 14.54C4 17.79 4 19.41 4.89 20.51C5.07 20.73 5.27 20.93 5.49 21.11C6.59 22 8.21 22 11.46 22C12.16 22 12.51 22 12.84 21.89C12.9 21.86 12.97 21.84 13.03 21.8C13.34 21.66 13.59 21.41 14.09 20.91L18.83 16.17C19.41 15.59 19.7 15.3 19.85 14.94C20 14.57 20 14.16 20 13.34Z"}]],"sections":[["path",{"d":"M3.89 20.11C2.5 18.72 2.5 16.48 2.5 12C2.5 7.52 2.5 5.28 3.89 3.89C5.28 2.5 7.52 2.5 12 2.5C16.48 2.5 18.72 2.5 20.11 3.89C21.5 5.28 21.5 7.52 21.5 12C21.5 16.48 21.5 18.72 20.11 20.11C18.72 21.5 16.48 21.5 12 21.5C7.52 21.5 5.28 21.5 3.89 20.11Z"}],["path",{"d":"M2.5 9L21.5 9"}],["path",{"d":"M8 21.5L8 9"}]],"play":[["path",{"d":"M18.89 12.85C18.54 14.19 16.87 15.14 13.53 17.04C10.3 18.87 8.68 19.79 7.38 19.42C6.84 19.27 6.35 18.98 5.96 18.58C5 17.61 5 15.74 5 12C5 8.26 5 6.39 5.96 5.42C6.35 5.02 6.84 4.73 7.38 4.58C8.68 4.21 10.3 5.13 13.53 6.96C16.87 8.86 18.54 9.81 18.89 11.15C19.04 11.71 19.04 12.29 18.89 12.85Z"}]],"image":[["circle",{"cx":"7.5","cy":"7.5","r":"1.5"}],["path",{"d":"M2.5 12C2.5 7.52 2.5 5.28 3.89 3.89C5.28 2.5 7.52 2.5 12 2.5C16.48 2.5 18.72 2.5 20.11 3.89C21.5 5.28 21.5 7.52 21.5 12C21.5 16.48 21.5 18.72 20.11 20.11C18.72 21.5 16.48 21.5 12 21.5C7.52 21.5 5.28 21.5 3.89 20.11C2.5 18.72 2.5 16.48 2.5 12Z"}],["path",{"d":"M5 21C9.37 15.78 14.27 8.88 21.5 13.54"}]],"layers":[["path",{"d":"M8.64 3.15L6.94 3.93C4.31 5.15 3 5.75 3 6.75C3 7.75 4.31 8.35 6.94 9.57L8.64 10.35C10.3 11.12 11.12 11.5 12 11.5C12.88 11.5 13.7 11.12 15.36 10.35L17.06 9.57C19.69 8.35 21 7.75 21 6.75C21 5.75 19.69 5.15 17.06 3.93L15.36 3.15C13.7 2.38 12.88 2 12 2C11.12 2 10.3 2.38 8.64 3.15Z"}],["path",{"d":"M20.79 11.1C20.93 11.3 21 11.5 21 11.73C21 12.71 19.69 13.31 17.06 14.51L15.36 15.28C13.7 16.04 12.88 16.41 12 16.41C11.12 16.41 10.3 16.04 8.64 15.28L6.94 14.51C4.31 13.31 3 12.71 3 11.73C3 11.5 3.07 11.3 3.21 11.1"}],["path",{"d":"M20.38 16.27C20.79 16.6 21 16.93 21 17.32C21 18.3 19.69 18.9 17.06 20.09L15.36 20.87C13.7 21.62 12.88 22 12 22C11.12 22 10.3 21.62 8.64 20.87L6.94 20.09C4.31 18.9 3 18.3 3 17.32C3 16.93 3.21 16.6 3.62 16.27"}]],"cursor":[["path",{"d":"M9.8 4.63L15.84 6.99C19.32 8.35 21.06 9.03 21 10.11C20.94 11.19 19.13 11.69 15.49 12.68C14.41 12.97 13.87 13.12 13.5 13.5C13.12 13.87 12.97 14.41 12.68 15.49C11.69 19.12 11.19 20.94 10.11 21C9.03 21.06 8.35 19.32 6.99 15.84L4.63 9.8C3.2 6.16 2.49 4.34 3.41 3.41C4.34 2.49 6.16 3.2 9.8 4.63Z"}]],"hand":[["path",{"d":"M18.5 11.5V8.75C18.5 7.78 19.28 7 20.25 7C21.22 7 22 7.78 22 8.75V14.8C22 18.78 18.78 22 14.8 22H12.06M8 14L5.62 11.22C5.22 10.76 4.65 10.5 4.05 10.5H3.92C2.86 10.5 2 11.36 2 12.42C2 12.8 2.11 13.17 2.32 13.48L5.78 18.67C7.17 20.75 9.5 22 12 22"}],["path",{"d":"M18.5 8.5V5.75C18.5 4.78 17.72 4 16.75 4C15.78 4 15 4.78 15 5.75V10.5"}],["path",{"d":"M15 10.5V3.75C15 2.78 14.22 2 13.25 2C12.28 2 11.5 2.78 11.5 3.75V10"}],["path",{"d":"M11.5 10V5.75C11.5 4.78 10.72 4 9.75 4C8.78 4 8 4.78 8 5.75V14"}]],"lens":[["path",{"d":"M18.5 19.12L21 21.62M20 15.12C20 12.08 17.54 9.62 14.5 9.62C11.46 9.62 9 12.08 9 15.12C9 18.16 11.46 20.62 14.5 20.62C17.54 20.62 20 18.16 20 15.12Z"}],["path",{"d":"M14.5 13.12V17.12M16.5 15.12H12.5"}],["path",{"d":"M10 3.62H14M3 10.62V14.62M6.5 21.62C4.57 21.62 3 20.05 3 18.12M17.5 3.62C19.43 3.62 21 5.19 21 7.12M3 7.12C3 5.19 4.57 3.62 6.5 3.62"}]],"minus":[["path",{"d":"M20 12L4 12"}]],"full":[["path",{"d":"M15.5 21C16.9 21 17.59 21 18.16 20.83C19.44 20.44 20.44 19.44 20.83 18.16C21 17.59 21 16.9 21 15.5M21 8.5C21 7.1 21 6.41 20.83 5.84C20.44 4.56 19.44 3.56 18.16 3.17C17.59 3 16.9 3 15.5 3M8.5 21C7.1 21 6.41 21 5.84 20.83C4.56 20.44 3.56 19.44 3.17 18.16C3 17.59 3 16.9 3 15.5M3 8.5C3 7.1 3 6.41 3.17 5.84C3.56 4.56 4.56 3.56 5.84 3.17C6.41 3 7.1 3 8.5 3"}]],"x":[["path",{"d":"M19 19L5 5"}],["path",{"d":"M19 5L5 19"}]]}

function Icon({ d, w = 2 }: { d: (string | Record<string, string>)[][]; w?: number }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="block size-full">
      {d.map(([tag, a], i) => (tag === "circle" ? <circle key={i} {...(a as object)} /> : tag === "rect" ? <rect key={i} {...(a as object)} /> : <path key={i} {...(a as object)} />))}
    </svg>
  )
}

function shot(name: string, ratio = 0) {
  const sheet = SHEET.r[name] ? SHEET : SHEET2
  const [x, y, w, full] = sheet.r[name]
  const h = ratio ? Math.min(full, w / ratio) : full
  return {
    backgroundImage: `url(${sheet === SHEET ? ATLAS : ATLAS2})`,
    backgroundSize: `${(sheet.w / w) * 100}% ${(sheet.h / h) * 100}%`,
    backgroundPosition: `${(x / (sheet.w - w)) * 100}% ${(y / (sheet.h - h)) * 100}%`,
  }
}

const LENS_TABLE = 256
const FALLOFF = Float64Array.from({ length: LENS_TABLE + 1 }, (_, i) => {
  const u = i / LENS_TABLE
  return ((Math.exp(-4 * u * u) - Math.exp(-4)) / (1 - Math.exp(-4))) ** 1.2
})
const sampleTable = (table: Float64Array, u: number) => {
  if (u >= 1) return table[LENS_TABLE]
  const p = u * LENS_TABLE
  const i = Math.floor(p)
  return table[i] + (table[i + 1] - table[i]) * (p - i)
}
type Geo = { x: Float64Array; y: Float64Array; w: Float64Array; h: Float64Array }

function pickTile(g: Geo, wx: number, wy: number, zoom: number, current: number, ok?: boolean[]) {
  const half = Math.min(28 / zoom, 120) / 2
  const x0 = wx - half, x1 = wx + half, y0 = wy - half, y1 = wy + half
  let best = -1, bestArea = 0, currentArea = 0
  for (let i = 0; i < g.x.length; i++) {
    if (ok && !ok[i]) continue
    const hw = g.w[i] / 2 + 8
    const w = Math.min(x1, g.x[i] + hw) - Math.max(x0, g.x[i] - hw)
    if (w <= 0) continue
    const hh = g.h[i] / 2 + 8
    const h = Math.min(y1, g.y[i] + hh) - Math.max(y0, g.y[i] - hh)
    if (h <= 0) continue
    const area = w * h
    if (i === current) currentArea = area
    if (area > bestArea) {
      bestArea = area
      best = i
    }
  }
  return current >= 0 && currentArea > 0 && currentArea * 1.25 >= bestArea ? current : best
}

function lensTargets(g: Geo, cluster: number[], centres: { x: number; y: number }[], target: number, centre: number, rw: number, zoom: number, width: number, height: number, strength: number, shown?: number) {
  const n = g.x.length
  const out = new Float64Array(n * 3)
  for (let i = 0; i < n; i++) out[i * 3 + 2] = 1
  if (target < 0 || strength <= 0) return out
  const cx = g.x[target], cy = g.y[target], own = cluster[target]
  const tw = g.w[target] * zoom, th = g.h[target] * zoom
  const bound = 0.45 * Math.min(width, height)
  const area = new Float64Array(LENS_TABLE + 1)
  const grow = (magnify: number) => {
    for (let j = 1; j <= LENS_TABLE; j++) {
      const s0 = 1 + (magnify - 1) * FALLOFF[j - 1] * strength, s1 = 1 + (magnify - 1) * FALLOFF[j] * strength
      area[j] = area[j - 1] + (((j - 1) / LENS_TABLE) * (s0 * s0 - 1) + (j / LENS_TABLE) * (s1 * s1 - 1)) / LENS_TABLE
    }
  }
  const moat = 0.06 * rw
  const shift = (u: number) => rw * (Math.sqrt(u * u + sampleTable(area, u)) - u) + moat * strength * Math.min(1, u / 0.35)
  let magnify = Math.max(1, Math.min(Math.max(1.3, centre / tw), bound / tw, bound / th))
  grow(magnify)
  const mine: number[] = []
  if (shown !== undefined) for (let i = 0; i < n; i++) if (cluster[i] === own) mine.push(i)
  const near = mine.flatMap((i, a) => (Math.hypot(g.x[i] - cx, g.y[i] - cy) < rw * 2.2 ? [a] : []))
  const rects = new Float64Array(mine.length * 5)
  const overlap = (a: number, b: number, axis: number) => Math.min(rects[a * 5 + axis] + rects[a * 5 + 2 + axis], rects[b * 5 + axis] + rects[b * 5 + 2 + axis]) - Math.max(rects[a * 5 + axis] - rects[a * 5 + 2 + axis], rects[b * 5 + axis] - rects[b * 5 + 2 + axis])
  const gap = rw * 0.02
  const parted = Uint32Array.from(near), partedLefts = new Float64Array(near.length)
  const every = Uint32Array.from(mine.keys()), everyLefts = new Float64Array(mine.length)
  const sweep = (order: Uint32Array, lefts: Float64Array, pair: (a: number, b: number) => void, reach: number) => {
    for (let p = 0; p < order.length; p++) {
      const a = order[p], l = rects[a * 5] - rects[a * 5 + 2]
      let q = p
      for (; q > 0 && lefts[q - 1] > l; q--) {
        order[q] = order[q - 1]
        lefts[q] = lefts[q - 1]
      }
      order[q] = a
      lefts[q] = l
    }
    for (let p = 0; p < order.length; p++) {
      const a = order[p], edge = rects[a * 5] + rects[a * 5 + 2] + reach
      const top = rects[a * 5 + 1] - rects[a * 5 + 3] - reach, bottom = rects[a * 5 + 1] + rects[a * 5 + 3] + reach
      for (let q = p + 1; q < order.length && lefts[q] < edge; q++) {
        const b = order[q]
        if (rects[b * 5 + 1] + rects[b * 5 + 3] > top && rects[b * 5 + 1] - rects[b * 5 + 3] < bottom) pair(a, b)
      }
    }
  }
  const part = (a: number, b: number, fa: number) => {
    const ox = overlap(a, b, 0) + gap, oy = overlap(a, b, 1) + gap
    if (ox <= 0 || oy <= 0) return false
    const axis = ox < oy ? 0 : 1, push = axis ? oy : ox
    const dir = Math.sign(rects[b * 5 + axis] - rects[a * 5 + axis]) || 1
    rects[a * 5 + axis] = rects[a * 5 + axis] - dir * push * fa
    rects[b * 5 + axis] = rects[b * 5 + axis] + dir * push * (1 - fa)
    return true
  }
  const place = () => {
    mine.forEach((i, a) => {
      const dx = g.x[i] - cx, dy = g.y[i] - cy, r = Math.hypot(dx, dy), u = r / rw
      const s = u < 1 ? 1 + (magnify - 1) * sampleTable(FALLOFF, u) * strength : 1, d = r > 1e-6 ? shift(u) / r : 0
      rects.set([g.x[i] + dx * d, g.y[i] + dy * d, (g.w[i] * s) / 2, (g.h[i] * s) / 2, s], a * 5)
    })
    for (let pass = 0; pass < 12; pass++) {
      let moved = false
      sweep(parted, partedLefts, (a, b) => {
        if (part(a, b, mine[a] === target ? 0 : mine[b] === target ? 1 : 0.5)) moved = true
      }, gap)
      if (!moved) break
    }
    const t = mine.indexOf(target)
    for (const a of near) if (a !== t) part(t, a, 0)
  }
  const hidden = () => {
    place()
    const seen = (a: number, b = -1) => {
      let l = rects[a * 5] - rects[a * 5 + 2], r = rects[a * 5] + rects[a * 5 + 2]
      let t = rects[a * 5 + 1] - rects[a * 5 + 3], u = rects[a * 5 + 1] + rects[a * 5 + 3]
      if (b >= 0) {
        l = Math.max(l, rects[b * 5] - rects[b * 5 + 2])
        r = Math.min(r, rects[b * 5] + rects[b * 5 + 2])
        t = Math.max(t, rects[b * 5 + 1] - rects[b * 5 + 3])
        u = Math.min(u, rects[b * 5 + 1] + rects[b * 5 + 3])
      }
      return Math.max(0, r - l) * Math.max(0, u - t)
    }
    const shows = Float64Array.from(mine, (_, a) => seen(a))
    sweep(every, everyLefts, (a, b) => {
      const over = rects[b * 5 + 4] > rects[a * 5 + 4] || (rects[b * 5 + 4] === rects[a * 5 + 4] && b > a)
      if (over) shows[a] = shows[a] - seen(a, b)
      else shows[b] = shows[b] - seen(b, a)
    }, 0)
    let worst = 0
    for (let a = 0; a < mine.length; a++) worst = Math.max(worst, 1 - Math.max(0, shows[a]) / (4 * rects[a * 5 + 2] * rects[a * 5 + 3]))
    return worst
  }
  if (shown !== undefined && hidden() > 1 - shown + 1e-6) {
    let lo = Math.min(magnify, 1.3), hi = magnify
    for (let step = 0; step < 8; step++) {
      magnify = (lo + hi) / 2
      grow(magnify)
      if (hidden() > 1 - shown + 1e-6) hi = magnify
      else lo = magnify
    }
    magnify = lo
    grow(magnify)
  }
  const slide = centres.map((c, k) => {
    if (k === own) return [0, 0]
    const dx = c.x - cx, dy = c.y - cy, r = Math.hypot(dx, dy), u = r / rw
    if (u >= 6 || r < 1e-6) return [0, 0]
    const fade = Math.min(1, Math.max(0, (u - 3) / 3))
    const d = shift(u) * (1 - fade * fade * (3 - 2 * fade))
    return [(dx / r) * d, (dy / r) * d]
  })
  for (let i = 0; i < n; i++) {
    if (cluster[i] !== own) {
      out[i * 3] = slide[cluster[i]][0]
      out[i * 3 + 1] = slide[cluster[i]][1]
      continue
    }
    const dx = g.x[i] - cx, dy = g.y[i] - cy, r = Math.hypot(dx, dy), u = r / rw
    out[i * 3] = r > 1e-6 ? (dx / r) * shift(u) : 0
    out[i * 3 + 1] = r > 1e-6 ? (dy / r) * shift(u) : 0
    out[i * 3 + 2] = u < 1 ? 1 + (magnify - 1) * sampleTable(FALLOFF, u) * strength : 1
  }
  if (mine.length) {
    place()
    mine.forEach((i, a) => {
      out[i * 3] = rects[a * 5] - g.x[i]
      out[i * 3 + 1] = rects[a * 5 + 1] - g.y[i]
    })
  }
  return out
}

const W = 1280
const SITE = ["linear.app", "mistral.ai", "vercel.com"]
const DISCS = [
  { id: "any.has", fav: "linear", title: "Linear" },
  { id: "any.may", fav: "mistral", title: "Mistral" },
  { id: "any.yep", fav: "vercel", title: "Vercel" },
]
const farGeo: Geo = { x: Float64Array.from(FAR.tiles, (t) => t[1] as number), y: Float64Array.from(FAR.tiles, (t) => t[2] as number), w: Float64Array.from(FAR.tiles, () => 240), h: Float64Array.from(FAR.tiles, (t) => t[3] as number) }
const farCluster = FAR.tiles.map((t) => t[4] as number)
const farCentres = FAR.discs.map(([x, y]) => ({ x, y }))
const discTops = FAR.discs.map((_, k) => {
  let best = -1
  FAR.tiles.forEach((t, i) => {
    if (t[4] === k && (best < 0 || (t[2] as number) - (t[3] as number) / 2 < (FAR.tiles[best][2] as number) - (FAR.tiles[best][3] as number) / 2)) best = i
  })
  return { x: FAR.tiles[best][1] as number, y: (FAR.tiles[best][2] as number) - (FAR.tiles[best][3] as number) / 2 }
})
const KIND = FAR.tiles.map(([id]) => (/^ls-|-s\d/.test(String(id)) ? "section" : "page"))
const COVER = ["l-home", "m-page", "v-page"]
const TEXT = FAR.tiles.map(([id, , , , k]) => (SITE[k as number] + " " + DISCS[k as number].title + " " + (SEC[id as string] ?? String(id).slice(2))).toLowerCase())
const MATCH: Record<string, (i: number) => boolean> = {
  all: () => true,
  websites: (i) => COVER.includes(FAR.tiles[i][0] as string),
  pages: (i) => KIND[i] === "page",
  sections: (i) => KIND[i] === "section",
  animations: () => false,
  images: () => false,
}
const FILTERS = [
  { key: "all", id: "any.orc", nodeLabel: "All Filter Chosen", iconId: "any.cfr", labelId: "any.vet", label: "All", icon: "grid" },
  { key: "websites", id: "any.mat", nodeLabel: "Dock Filter", iconId: "any.pub", labelId: "any.mau", label: "Websites", icon: "globe" },
  { key: "pages", id: "any.vau", nodeLabel: "Dock Filter", iconId: "any.our", labelId: "any.cop", label: "Pages", icon: "file" },
  { key: "sections", id: "any.wok", nodeLabel: "Dock Filter", iconId: "any.bid", labelId: "any.fry", label: "Sections", icon: "sections" },
  { key: "animations", id: "any.cos", nodeLabel: "Dock Filter", iconId: "any.was", labelId: "any.zip", label: "Animations", icon: "play" },
  { key: "images", id: "any.bbc", nodeLabel: "Dock Filter", iconId: "any.sam", labelId: "any.gud", label: "Images", icon: "image" },
].map((f) => ({ ...f, count: FAR.tiles.filter((_, i) => MATCH[f.key](i)).length }))
const BOX = FAR.discs.reduce((b, [x, y, r]) => [Math.min(b[0], x - r), Math.min(b[1], y - r), Math.max(b[2], x + r), Math.max(b[3], y + r)], [Infinity, Infinity, -Infinity, -Infinity])
const MAX_Z = 1
const REST = FAR.tiles.reduce((best, t, i) => (String(t[0]).startsWith("l-") && (best < 0 || Math.hypot((t[1] as number) - FAR.discs[0][0], (t[2] as number) - FAR.discs[0][1]) < Math.hypot((FAR.tiles[best][1] as number) - FAR.discs[0][0], (FAR.tiles[best][2] as number) - FAR.discs[0][1])) ? i : best), -1)
const CAM_TRANSITION = "transform 420ms cubic-bezier(0.22, 1, 0.36, 1)"
const DISC_TRANSITION = "transform 420ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms ease-out"
const TILE_TRANSITION = "transform 280ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease-out"
type View = { x: number; y: number; z: number; disc: number }
const overviewFor = (h: number, W: number): View => {
  const z = Math.min(0.25, (W - 48) / (BOX[2] - BOX[0]), (h - 188) / (BOX[3] - BOX[1]))
  return { x: (BOX[0] + BOX[2]) / 2, y: (BOX[1] + BOX[3]) / 2 - 14 / z, z, disc: -1 }
}
const framing = (k: number, h: number): View => ({ x: FAR.discs[k][0], y: FAR.discs[k][1], z: Math.min(0.5, Math.max(0.4, (h * 0.84) / (2 * FAR.discs[k][2]))), disc: k })
const lensGate = (z: number) => {
  const u = Math.min(1, Math.max(0, (240 * z - 110) / 65))
  return 1 - u * u * (3 - 2 * u)
}

function Tip({ label, hint, side = "up" }: { label: string; hint?: string | number; side?: string }) {
  return (
    <span aria-hidden="true" data-side={side} className="pointer-events-none absolute bottom-[calc(100%+12px)] left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-[13px] font-medium leading-4 [background-color:var(--ink-12)] [color:var(--ink-1)] opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-hover:delay-200 data-[side=down]:top-[calc(100%+10px)] data-[side=down]:right-0 data-[side=down]:bottom-auto data-[side=down]:left-auto data-[side=down]:translate-x-0 data-[side=end]:right-0 data-[side=end]:left-auto data-[side=end]:translate-x-0">
      {label}
      {hint !== undefined && <span className="[color:var(--ink-9)]">{hint}</span>}
    </span>
  )
}

/** The playable sample library in the hero: lens, framing, search, dock filters, zoom and the hand tool. */
export function HeroAppWindow() {
  const body = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const grab = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null)
  const current = useRef(-1)
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  const [size, setSize] = useState({ w: 1080, h: 592 })
  const [view, setView] = useState<View | null>(null)
  const [ptr, setPtr] = useState<{ x: number; y: number } | null>(null)
  const [away, setAway] = useState(true)
  const [tool, setTool] = useState("arrow")
  const [lensOn, setLensOn] = useState(true)
  const [filter, setFilter] = useState("all")
  const [query, setQuery] = useState("")
  const [focused, setFocused] = useState(false)
  const [dragging, setDragging] = useState(false)

  useIsoLayoutEffect(() => {
    const el = body.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Phones lay the app out at 560 px instead of 1280 so its controls stay readable.
  const compact = size.w < 640
  const W = compact ? 560 : 1280
  const k = size.w / W
  const H = size.h / k
  const home = overviewFor(H, W)
  const v = view ?? home
  const pct = Math.round(v.z * 100)
  const q = query.trim().toLowerCase()
  const ok = useMemo(() => FAR.tiles.map((_, i) => MATCH[filter](i) && (!q || TEXT[i].includes(q))), [filter, q])
  const shown = ok.filter(Boolean).length
  const strength = lensOn && tool === "arrow" ? lensGate(v.z) : 0
  const toWorld = (p: { x: number; y: number }) => ({ x: (p.x - W / 2) / v.z + v.x, y: (p.y - H / 2) / v.z + v.y })
  const toApp = (e: { clientX: number; clientY: number }) => {
    const r = body.current!.getBoundingClientRect()
    return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k }
  }

  let target = -1
  if (ptr && !dragging) {
    const w = toWorld(ptr)
    const hit = pickTile(farGeo, w.x, w.y, v.z, current.current, ok)
    target = hit >= 0 && (v.disc < 0 || farCluster[hit] === v.disc) ? hit : -1
  } else if (away && v.disc < 0 && ok[REST]) target = REST
  current.current = target
  const lens = useMemo(() => (v.disc >= 0 ? lensTargets(farGeo, farCluster, farCentres, target, 400, 768, v.z, W, H, strength, 0.1) : lensTargets(farGeo, farCluster, farCentres, target, 280, 512, v.z, W, H, strength)), [target, v.disc, v.z, H, strength])

  const zoomTo = (z: number) => {
    const nz = Math.min(MAX_Z, Math.max(home.z, z))
    if (v.disc >= 0 && nz < framing(v.disc, H).z * 0.7) setView(null)
    else setView({ ...v, z: nz })
  }

  useIsoLayoutEffect(() => {
    keys.current = (e) => {
      const root = body.current?.parentElement
      if (!root || !(root.matches(":hover") || root.contains(document.activeElement))) return
      const typing = (e.target as HTMLElement | null)?.tagName === "INPUT"
      if (e.key === "Escape") {
        if (typing && query) setQuery("")
        else if (typing) input.current?.blur()
        else setView(null)
        return
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === "/") {
        e.preventDefault()
        input.current?.focus()
      } else if (e.key === "l" || e.key === "L") setLensOn((on) => !on)
      else if (e.key === "v" || e.key === "V") setTool("arrow")
      else if (e.key === "h" || e.key === "H") setTool("hand")
      else if (e.key === "+" || e.key === "=") zoomTo(v.z * 1.25)
      else if (e.key === "-" || e.key === "_") zoomTo(v.z / 1.25)
      else if (e.key === "0") setView(null)
      else if (e.key.startsWith("Arrow")) {
        e.preventDefault()
        const d = 60 / (k * v.z)
        setView({ ...v, x: v.x + (e.key === "ArrowRight" ? d : e.key === "ArrowLeft" ? -d : 0), y: v.y + (e.key === "ArrowDown" ? d : e.key === "ArrowUp" ? -d : 0) })
      }
    }
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e)
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("[data-island]")) return
    grab.current = { x: e.clientX, y: e.clientY, vx: v.x, vy: v.y, moved: false }
    body.current?.setPointerCapture(e.pointerId)
  }

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = grab.current
    if (g) {
      const dx = e.clientX - g.x
      const dy = e.clientY - g.y
      if (!g.moved && Math.abs(dx) + Math.abs(dy) > 3) {
        g.moved = true
        setDragging(true)
      }
      if (g.moved) setView({ ...v, x: g.vx - dx / (k * v.z), y: g.vy - dy / (k * v.z) })
      return
    }
    if ((e.target as HTMLElement).closest("[data-island]")) setPtr(null)
    else setPtr(toApp(e))
  }

  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = grab.current
    grab.current = null
    if (body.current?.hasPointerCapture(e.pointerId)) body.current.releasePointerCapture(e.pointerId)
    if (!g) return
    if (g.moved) return setDragging(false)
    if (tool === "hand") return
    const w = toWorld(toApp(e))
    const hit = pickTile(farGeo, w.x, w.y, v.z, -1, ok)
    if (hit >= 0 && farCluster[hit] !== v.disc) setView(framing(farCluster[hit], H))
    else if (hit < 0 && v.disc >= 0) setView(null)
  }

  return (
    <div className="flex w-full flex-1 flex-col [background-color:var(--card)] border-t [border-top-color:var(--dev-fiber)] border-b [border-bottom-color:var(--dev-fiber)] border-l [border-left-color:var(--dev-fiber)] border-r [border-right-color:var(--dev-fiber)] shadow-[0px_2px_4px_var(--dev-shadow),0px_24px_60px_var(--dev-shadow)] font-sans text-base font-normal not-italic leading-normal tracking-[0px] rounded-[20px] overflow-clip">
      <div ref={body} data-tool={tool} data-dragging={dragging} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onPointerEnter={() => setAway(false)} onPointerLeave={() => { setAway(true); setPtr(null) }} className="relative w-full flex-1 overflow-clip select-none touch-pan-y [background-color:var(--ground)] data-[tool=hand]:cursor-grab data-[dragging=true]:cursor-grabbing">
        <div style={{ width: W, height: H, transform: `scale(${k})` }} className="absolute left-0 top-0 origin-top-left [color:var(--ink-12)]">
          <div className="absolute inset-0 isolate overflow-hidden">
            <div style={{ transform: `translate3d(${W / 2 - v.x * v.z}px, ${H / 2 - v.y * v.z}px, 0) scale(${v.z})`, transition: dragging ? "none" : CAM_TRANSITION }} className="absolute top-0 left-0 origin-top-left">
              {FAR.tiles.map((tile, i) => {
                const lx = lens[i * 3]
                const ly = lens[i * 3 + 1]
                const ls = lens[i * 3 + 2]
                const dimmed = !ok[i] || (v.disc >= 0 && farCluster[i] !== v.disc)
                return (
                  <div
                    key={i}
                    data-fade={tile[3] === 300}
                    className="absolute overflow-hidden [background-color:var(--ink-3)] data-[fade=true]:[mask-image:linear-gradient(to_bottom,#000_78%,transparent)]"
                    style={{
                      left: (tile[1] as number) - 120,
                      top: (tile[2] as number) - (tile[3] as number) / 2,
                      width: 240,
                      height: tile[3] as number,
                      zIndex: i === target ? 999 : Math.round(ls * 100),
                      transform: lx || ly || ls !== 1 ? `translate3d(${lx}px, ${ly}px, 0) scale(${ls})` : undefined,
                      opacity: dimmed ? 0.12 : undefined,
                      transition: TILE_TRANSITION,
                      ...shot(tile[0] as string),
                    }}
                  />
                )
              })}
            </div>
          </div>
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-20 bg-linear-to-b from-(--ground) to-transparent" />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-24 bg-linear-to-t from-(--ground) to-transparent" />
          <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
            {discTops.map((top, i) => {
              const showDisc = v.z < 0.3
              const dx = (top.x - v.x) * v.z + W / 2
              const dy = (top.y - v.y) * v.z + H / 2 - 33
              return (
                <button
                  key={DISCS[i].id}
                  type="button"
                  data-island="true"
                  aria-label={"Focus " + SITE[i]}
                  tabIndex={showDisc ? undefined : -1}
                  aria-hidden={!showDisc || undefined}
                  onClick={() => setView(framing(i, H))}
                  style={{
                    transform: `translate3d(${dx}px, ${dy}px, 0) translateX(-50%)`,
                    opacity: showDisc ? 1 : 0,
                    transition: dragging ? "opacity 140ms ease-out" : DISC_TRANSITION,
                  }}
                  className={`site-pop-in absolute left-0 top-0 flex h-7 items-center gap-1.5 rounded-full px-2 [animation-delay:350ms] [background-color:var(--control)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] hover:[background-color:var(--ink-2)] ${showDisc ? "pointer-events-auto" : "pointer-events-none"}`}
                >
                  <span className="block size-3.5 shrink-0 rounded-[4px]" style={shot("fav-" + DISCS[i].fav)} />
                  {DISCS[i].title}
                </button>
              )
            })}
          </div>
          {shown === 0 && (
            <div data-island="true" className="site-pop-in absolute top-[46%] left-1/2 z-30 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1.5 text-center">
              <span className="text-[15px] font-medium [color:var(--ink-12)]">{q ? "No matches for “" + query.trim() + "”" : filter === "animations" ? "No animations yet" : "No images yet"}</span>
              {q ? (
                <button type="button" onClick={() => { setQuery(""); setFilter("all") }} className="text-[13px] underline decoration-(--ink-7) underline-offset-2 [color:var(--ink-11)] hover:[color:var(--ink-12)]">Clear the search</button>
              ) : (
                <span className="max-w-[320px] text-[13px] leading-5 [color:var(--ink-11)]">{filter === "animations" ? "Hover and scroll recordings land here as Snip captures sites." : "Images you drop on the canvas land here."}</span>
              )}
            </div>
          )}
          <div className="absolute top-[26px] left-[18px] z-[70] flex gap-2">
            <div className="size-3 rounded-full [background-color:var(--video-red)] shadow-[inset_0_0_0_0.5px_rgb(0_0_0/0.15)]" />
            <div className="size-3 rounded-full [background-color:var(--video-yellow)] shadow-[inset_0_0_0_0.5px_rgb(0_0_0/0.15)]" />
            <div className="size-3 rounded-full [background-color:var(--play-mint)] shadow-[inset_0_0_0_0.5px_rgb(0_0_0/0.15)]" />
          </div>
          <div className="pointer-events-none absolute inset-x-0 top-0 z-50 grid grid-cols-[64px_minmax(0,1fr)] items-center gap-3 px-6 py-3 sm:grid-cols-[minmax(0,1fr)_384px_minmax(0,1fr)] *:pointer-events-auto">
            <div />
            <label data-island="true" className="flex h-10 w-full cursor-text items-center gap-2 rounded-full px-3 [background-color:color-mix(in_oklab,var(--control)_90%,transparent)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] backdrop-blur-md transition-shadow duration-150 has-[input:focus]:shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08),0_0_0_3px_var(--dev-sky)]">
              <span className="size-3.5 shrink-0 [color:var(--ink-9)]">
                <Icon d={IC.search} />
              </span>
              <input ref={input} value={query} onChange={(e) => setQuery(e.target.value)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} placeholder="Search saves" aria-label="Search your saves" className="min-w-0 flex-1 bg-transparent outline-none [color:var(--ink-12)] placeholder:[color:var(--ink-10)]" />
              {!focused && !query && (
                <span className="grid h-5 min-w-5 place-items-center rounded-[4px] px-1 text-[12px] [background-color:var(--ink-3)] [color:var(--ink-10)]">/</span>
              )}
              {query && (
                <button type="button" aria-label="Clear search" onClick={() => setQuery("")} className="grid size-5 shrink-0 place-items-center rounded-full [background-color:var(--ink-3)] [color:var(--ink-11)] hover:[color:var(--ink-12)]">
                  <span className="size-3">
                    <Icon d={IC.x} w={2.5} />
                  </span>
                </button>
              )}
            </label>
            <div className="hidden items-center gap-3 justify-self-end sm:flex">
              <span className="flex h-8 w-fit items-center whitespace-nowrap rounded-full px-3 text-left [font-family:var(--gallery-mono)] text-[14px] leading-none font-normal tracking-[0px] not-italic [color:var(--play-ink-soft)] [background-color:color-mix(in_oklab,var(--control)_90%,transparent)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] backdrop-blur-md">sample library · click around</span>
              <div data-island="true" className="flex h-10 items-center gap-1.5 rounded-full p-1 [background-color:color-mix(in_oklab,var(--control)_90%,transparent)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] backdrop-blur-md">
                <button type="button" aria-label="Connect MCP" className="group relative grid size-8 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] hover:[color:var(--ink-12)]">
                  <span className="size-4">
                    <Icon d={IC.mcp} />
                  </span>
                  <Tip label="Connect MCP" side="down" />
                </button>
                <div className="grid size-8 place-items-center rounded-full text-[12px] uppercase [background-color:var(--ink-3)] [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-4)]">
                  <span>M</span>
                </div>
              </div>
            </div>
          </div>
          <div className={"pointer-events-none absolute inset-x-0 bottom-0 z-50 items-end gap-3 px-6 pb-6 *:pointer-events-auto " + (compact ? "flex justify-between" : "grid grid-cols-[minmax(max-content,1fr)_auto_minmax(max-content,1fr)]")}>
            <div className={compact ? "hidden" : "flex justify-start"}>
              <div data-island="true" className="flex h-12 items-center rounded-full px-5 whitespace-nowrap tabular-nums [background-color:var(--control)] [color:var(--ink-11)] shadow-[0_0_0_1px_rgb(33_32_28/0.08),0_1px_2px_0_rgb(33_32_28/0.12),0_4px_8px_-4px_rgb(33_32_28/0.16)]">
                <span>{FAR.tiles.length} saved</span>
              </div>
            </div>
            <div data-island="true" className="flex h-12 shrink-0 items-center gap-0.5 rounded-full p-1 [background-color:var(--control)] shadow-[0_0_0_1px_rgb(33_32_28/0.08),0_1px_2px_0_rgb(33_32_28/0.12),0_4px_8px_-4px_rgb(33_32_28/0.16)]">
              <button type="button" aria-label="Add a site or images" className="group relative grid size-10 shrink-0 place-items-center rounded-full [background-color:var(--ink-3)] [color:var(--ink-12)] transition-colors duration-150 hover:[background-color:var(--ink-4)] active:scale-[0.94]">
                <span className="block size-[18px] transition-transform duration-200 group-hover:rotate-90">
                  <Icon d={IC.plus} />
                </span>
                <Tip label="Add a site or images" />
              </button>
              <span className="mx-1 h-5 w-px shrink-0 [background-color:var(--ink-5)]" />
              {FILTERS.map((f) => (
                <button key={f.key} type="button" aria-label={f.label} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)} className="group relative flex h-10 shrink-0 items-center gap-1.5 rounded-full px-3 whitespace-nowrap [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] hover:[color:var(--ink-12)] active:scale-[0.97] aria-pressed:[background-color:var(--ink-12)] aria-pressed:[color:var(--ink-1)] aria-pressed:hover:[background-color:var(--ink-12)] aria-pressed:hover:[color:var(--ink-1)]">
                  <span className="size-[18px] shrink-0">
                    <Icon d={IC[f.icon]} />
                  </span>
                  {!compact && <span>{f.label}</span>}
                  <Tip label={f.label} hint={f.count} />
                </button>
              ))}
              {!compact && (<>
<span className="mx-1 h-5 w-px shrink-0 [background-color:var(--ink-5)]" />
              <button type="button" aria-label="Boards, in All saves" className="group relative grid size-10 shrink-0 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] hover:[color:var(--ink-12)]">
                <span className="size-[18px]">
                  <Icon d={IC.layers} />
                </span>
                <Tip label="Boards" hint="All saves" />
              </button>
</>)}
            </div>
            <div className="flex justify-end">
              <div data-island="true" className="flex h-12 shrink-0 items-center gap-0.5 rounded-full p-1 [background-color:var(--control)] shadow-[0_0_0_1px_rgb(33_32_28/0.08),0_1px_2px_0_rgb(33_32_28/0.12),0_4px_8px_-4px_rgb(33_32_28/0.16)]">
                {!compact && (<>
<button type="button" aria-label="Select" aria-pressed={tool === "arrow"} onClick={() => setTool("arrow")} className="group relative grid size-10 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] active:scale-[0.94] aria-pressed:[background-color:var(--ink-4)] aria-pressed:[color:var(--ink-12)]">
                  <span className="size-[18px]">
                    <Icon d={IC.cursor} w={1.5} />
                  </span>
                  <Tip label="Select" hint="V" />
                </button>
                <button type="button" aria-label="Hand" aria-pressed={tool === "hand"} onClick={() => setTool("hand")} className="group relative grid size-10 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] active:scale-[0.94] aria-pressed:[background-color:var(--ink-4)] aria-pressed:[color:var(--ink-12)]">
                  <span className="size-[18px]">
                    <Icon d={IC.hand} w={1.5} />
                  </span>
                  <Tip label="Hand" hint="H" />
                </button>
                <span className="mx-1 h-5 w-px shrink-0 [background-color:var(--ink-5)]" />
</>)}
                <button type="button" aria-label="Lens" aria-pressed={lensOn} onClick={() => setLensOn((on) => !on)} className="group relative grid size-10 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] active:scale-[0.94] aria-pressed:[background-color:var(--ink-4)] aria-pressed:[color:var(--ink-12)]">
                  <span className="size-[18px]">
                    <Icon d={IC.lens} w={1.5} />
                  </span>
                  <Tip label={lensOn ? "Lens on" : "Lens off"} hint="L" />
                </button>
{!compact && (<>
                <span className="mx-1 h-5 w-px shrink-0 [background-color:var(--ink-5)]" />
                <button type="button" aria-label="Zoom out" aria-disabled={v.z <= home.z + 0.001} onClick={() => zoomTo(v.z / 1.25)} className="grid size-10 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] active:scale-[0.92] aria-disabled:pointer-events-none aria-disabled:opacity-40">
                  <span className="size-[18px]">
                    <Icon d={IC.minus} />
                  </span>
                </button>
                <button type="button" aria-label={"Zoom " + pct + "%, reset to 100%"} onClick={() => zoomTo(1)} className="grid h-10 w-12 place-items-center rounded-full tabular-nums transition-colors duration-150 hover:[background-color:var(--ink-3)]">{pct + "%"}</button>
                <button type="button" aria-label="Zoom in" aria-disabled={v.z >= MAX_Z - 0.001} onClick={() => zoomTo(v.z * 1.25)} className="grid size-10 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] active:scale-[0.92] aria-disabled:pointer-events-none aria-disabled:opacity-40">
                  <span className="size-[18px]">
                    <Icon d={IC.plus} />
                  </span>
                </button>
                <button type="button" aria-label="Recenter" onClick={() => setView(null)} className="group relative grid size-10 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] active:scale-[0.92]">
                  <span className="size-4">
                    <Icon d={IC.full} />
                  </span>
                  <Tip label="Recenter" hint="0" side="end" />
                </button>
</>)}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
