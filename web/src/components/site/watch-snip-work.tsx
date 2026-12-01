// Ported from the Wonder prototype "Watch Snip work coded demo". Sample data and sprite atlases live in public/site.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { motion, AnimatePresence, LayoutGroup, MotionConfig } from "motion/react"

// Layout effects measure real DOM boxes; during prerendering there is none, so
// they degrade to passive effects instead of warning about SSR.
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect

const ATLAS = "/site/atlas.webp"
const PREVIEW = "/site/demo-preview.webp"
const SHEET: { w: number; h: number; r: Record<string, number[]> } = {"w":1920,"h":2864,"r":{"m-s0":[0,0,480,233],"m-s1":[480,0,480,91],"m-s2":[960,0,480,267],"m-s3":[1440,0,480,752],"m-s4":[480,91,480,288],"m-s5":[0,233,480,171],"m-s6":[960,267,480,289],"v-s0":[480,379,480,21],"v-s1":[480,400,480,348],"v-s2":[0,404,480,291],"v-s3":[960,556,480,291],"v-s4":[0,695,480,206],"v-s5":[480,748,480,285],"v-s6":[1440,752,480,282],"l-home":[960,847,480,600],"l-customers":[0,901,480,600],"l-pricing":[480,1033,480,600],"l-about":[1440,1034,480,600],"l-enterprise":[960,1447,480,600],"l-now":[0,1501,480,600],"l-contact":[480,1633,480,531],"l-docs":[1440,1634,480,436],"l-intake":[960,2047,480,600],"l-plan":[1440,2070,480,600],"m-page":[0,2101,480,600],"v-page":[480,2164,480,600],"lh-t0":[0,2764,160,100],"lh-t1":[160,2764,160,100],"lh-t2":[320,2764,160,100],"lh-t3":[480,2764,160,100],"lh-t4":[640,2764,160,100],"lh-t5":[800,2764,160,100],"fav-linear":[960,2764,64,64],"fav-mistral":[1024,2764,64,64],"fav-vercel":[1088,2764,64,64]}}
const IC: Record<string, (string | Record<string, string>)[][]> = {"pause":[["path",{"d":"M4 7C4 5.59 4 4.88 4.44 4.44C4.88 4 5.59 4 7 4C8.41 4 9.12 4 9.56 4.44C10 4.88 10 5.59 10 7V17C10 18.41 10 19.12 9.56 19.56C9.12 20 8.41 20 7 20C5.59 20 4.88 20 4.44 19.56C4 19.12 4 18.41 4 17V7Z"}],["path",{"d":"M14 7C14 5.59 14 4.88 14.44 4.44C14.88 4 15.59 4 17 4C18.41 4 19.12 4 19.56 4.44C20 4.88 20 5.59 20 7V17C20 18.41 20 19.12 19.56 19.56C19.12 20 18.41 20 17 20C15.59 20 14.88 20 14.44 19.56C14 19.12 14 18.41 14 17V7Z"}]],"search":[["path",{"d":"M17 17L21 21"}],["path",{"d":"M19 11C19 6.58 15.42 3 11 3C6.58 3 3 6.58 3 11C3 15.42 6.58 19 11 19C15.42 19 19 15.42 19 11Z"}]],"mcp":[["path",{"d":"M3.5 11.75L11.67 3.58C12.78 2.47 14.57 2.47 15.67 3.58C16.78 4.68 16.78 6.47 15.67 7.58M15.67 7.58L9.5 13.75M15.67 7.58C16.78 6.47 18.57 6.47 19.67 7.58C20.78 8.68 20.78 10.47 19.67 11.58L12.71 18.54C12.32 18.93 12.32 19.57 12.71 19.96L14 21.25"}],["path",{"d":"M17.5 9.75L11.33 15.92C10.22 17.03 8.43 17.03 7.33 15.92C6.22 14.82 6.22 13.03 7.33 11.92L13.5 5.75"}]],"plus":[["path",{"d":"M12 4V20"}],["path",{"d":"M20 12L4 12"}]],"grid":[["path",{"d":"M3.89 9.66C4.39 10 5.1 10 6.5 10C7.9 10 8.61 10 9.11 9.66C9.33 9.52 9.52 9.33 9.66 9.11C10 8.61 10 7.9 10 6.5C10 5.1 10 4.39 9.66 3.89C9.52 3.67 9.33 3.48 9.11 3.34C8.61 3 7.9 3 6.5 3C5.1 3 4.39 3 3.89 3.34C3.67 3.48 3.48 3.67 3.34 3.89C3 4.39 3 5.1 3 6.5C3 7.9 3 8.61 3.34 9.11C3.48 9.33 3.67 9.52 3.89 9.66Z"}],["path",{"d":"M14.89 9.66C15.39 10 16.1 10 17.5 10C18.9 10 19.61 10 20.11 9.66C20.33 9.52 20.52 9.33 20.66 9.11C21 8.61 21 7.9 21 6.5C21 5.1 21 4.39 20.66 3.89C20.52 3.67 20.33 3.48 20.11 3.34C19.61 3 18.9 3 17.5 3C16.1 3 15.39 3 14.89 3.34C14.67 3.48 14.48 3.67 14.34 3.89C14 4.39 14 5.1 14 6.5C14 7.9 14 8.61 14.34 9.11C14.48 9.33 14.67 9.52 14.89 9.66Z"}],["path",{"d":"M3.89 20.66C4.39 21 5.1 21 6.5 21C7.9 21 8.61 21 9.11 20.66C9.33 20.52 9.52 20.33 9.66 20.11C10 19.61 10 18.9 10 17.5C10 16.1 10 15.39 9.66 14.89C9.52 14.67 9.33 14.48 9.11 14.34C8.61 14 7.9 14 6.5 14C5.1 14 4.39 14 3.89 14.34C3.67 14.48 3.48 14.67 3.34 14.89C3 15.39 3 16.1 3 17.5C3 18.9 3 19.61 3.34 20.11C3.48 20.33 3.67 20.52 3.89 20.66Z"}],["path",{"d":"M14.89 20.66C15.39 21 16.1 21 17.5 21C18.9 21 19.61 21 20.11 20.66C20.33 20.52 20.52 20.33 20.66 20.11C21 19.61 21 18.9 21 17.5C21 16.1 21 15.39 20.66 14.89C20.52 14.67 20.33 14.48 20.11 14.34C19.61 14 18.9 14 17.5 14C16.1 14 15.39 14 14.89 14.34C14.67 14.48 14.48 14.67 14.34 14.89C14 15.39 14 16.1 14 17.5C14 18.9 14 19.61 14.34 20.11C14.48 20.33 14.67 20.52 14.89 20.66Z"}]],"globe":[["circle",{"cx":"12","cy":"12","r":"10"}],["path",{"d":"M8 12C8 18 12 22 12 22C12 22 16 18 16 12C16 6 12 2 12 2C12 2 8 6 8 12Z"}],["path",{"d":"M21 15H3"}],["path",{"d":"M21 9H3"}]],"file":[["path",{"d":"M8 7L16 7"}],["path",{"d":"M8 11L12 11"}],["path",{"d":"M13 21.5V21C13 18.17 13 16.76 13.88 15.88C14.76 15 16.17 15 19 15H19.5M20 13.34V10C20 6.23 20 4.34 18.83 3.17C17.66 2 15.77 2 12 2C8.23 2 6.34 2 5.17 3.17C4 4.34 4 6.23 4 10L4 14.54C4 17.79 4 19.41 4.89 20.51C5.07 20.73 5.27 20.93 5.49 21.11C6.59 22 8.21 22 11.46 22C12.16 22 12.51 22 12.84 21.89C12.9 21.86 12.97 21.84 13.03 21.8C13.34 21.66 13.59 21.41 14.09 20.91L18.83 16.17C19.41 15.59 19.7 15.3 19.85 14.94C20 14.57 20 14.16 20 13.34Z"}]],"sections":[["path",{"d":"M3.89 20.11C2.5 18.72 2.5 16.48 2.5 12C2.5 7.52 2.5 5.28 3.89 3.89C5.28 2.5 7.52 2.5 12 2.5C16.48 2.5 18.72 2.5 20.11 3.89C21.5 5.28 21.5 7.52 21.5 12C21.5 16.48 21.5 18.72 20.11 20.11C18.72 21.5 16.48 21.5 12 21.5C7.52 21.5 5.28 21.5 3.89 20.11Z"}],["path",{"d":"M2.5 9L21.5 9"}],["path",{"d":"M8 21.5L8 9"}]],"play":[["path",{"d":"M18.89 12.85C18.54 14.19 16.87 15.14 13.53 17.04C10.3 18.87 8.68 19.79 7.38 19.42C6.84 19.27 6.35 18.98 5.96 18.58C5 17.61 5 15.74 5 12C5 8.26 5 6.39 5.96 5.42C6.35 5.02 6.84 4.73 7.38 4.58C8.68 4.21 10.3 5.13 13.53 6.96C16.87 8.86 18.54 9.81 18.89 11.15C19.04 11.71 19.04 12.29 18.89 12.85Z"}]],"image":[["circle",{"cx":"7.5","cy":"7.5","r":"1.5"}],["path",{"d":"M2.5 12C2.5 7.52 2.5 5.28 3.89 3.89C5.28 2.5 7.52 2.5 12 2.5C16.48 2.5 18.72 2.5 20.11 3.89C21.5 5.28 21.5 7.52 21.5 12C21.5 16.48 21.5 18.72 20.11 20.11C18.72 21.5 16.48 21.5 12 21.5C7.52 21.5 5.28 21.5 3.89 20.11C2.5 18.72 2.5 16.48 2.5 12Z"}],["path",{"d":"M5 21C9.37 15.78 14.27 8.88 21.5 13.54"}]],"layers":[["path",{"d":"M8.64 3.15L6.94 3.93C4.31 5.15 3 5.75 3 6.75C3 7.75 4.31 8.35 6.94 9.57L8.64 10.35C10.3 11.12 11.12 11.5 12 11.5C12.88 11.5 13.7 11.12 15.36 10.35L17.06 9.57C19.69 8.35 21 7.75 21 6.75C21 5.75 19.69 5.15 17.06 3.93L15.36 3.15C13.7 2.38 12.88 2 12 2C11.12 2 10.3 2.38 8.64 3.15Z"}],["path",{"d":"M20.79 11.1C20.93 11.3 21 11.5 21 11.73C21 12.71 19.69 13.31 17.06 14.51L15.36 15.28C13.7 16.04 12.88 16.41 12 16.41C11.12 16.41 10.3 16.04 8.64 15.28L6.94 14.51C4.31 13.31 3 12.71 3 11.73C3 11.5 3.07 11.3 3.21 11.1"}],["path",{"d":"M20.38 16.27C20.79 16.6 21 16.93 21 17.32C21 18.3 19.69 18.9 17.06 20.09L15.36 20.87C13.7 21.62 12.88 22 12 22C11.12 22 10.3 21.62 8.64 20.87L6.94 20.09C4.31 18.9 3 18.3 3 17.32C3 16.93 3.21 16.6 3.62 16.27"}]],"palette":[["path",{"d":"M22 12C22 6.48 17.52 2 12 2C6.48 2 2 6.48 2 12C2 17.52 6.48 22 12 22C12.84 22 14 22.12 14 21C14 20.39 13.68 19.92 13.37 19.45C12.91 18.77 12.45 18.1 13 17C13.67 15.67 14.78 15.67 16.48 15.67C17.33 15.67 18.33 15.67 19.5 15.5C21.6 15.2 22 13.91 22 12Z"}],["circle",{"cx":"9.5","cy":"8.5","r":"1.5"}],["circle",{"cx":"16.5","cy":"9.5","r":"1.5"}],["path",{"d":"M7.12 15H7M7.25 15C7.25 15.14 7.14 15.25 7 15.25C6.86 15.25 6.75 15.14 6.75 15C6.75 14.86 6.86 14.75 7 14.75C7.14 14.75 7.25 14.86 7.25 15Z"}]],"cursor":[["path",{"d":"M9.8 4.63L15.84 6.99C19.32 8.35 21.06 9.03 21 10.11C20.94 11.19 19.13 11.69 15.49 12.68C14.41 12.97 13.87 13.12 13.5 13.5C13.12 13.87 12.97 14.41 12.68 15.49C11.69 19.12 11.19 20.94 10.11 21C9.03 21.06 8.35 19.32 6.99 15.84L4.63 9.8C3.2 6.16 2.49 4.34 3.41 3.41C4.34 2.49 6.16 3.2 9.8 4.63Z"}]],"hand":[["path",{"d":"M18.5 11.5V8.75C18.5 7.78 19.28 7 20.25 7C21.22 7 22 7.78 22 8.75V14.8C22 18.78 18.78 22 14.8 22H12.06M8 14L5.62 11.22C5.22 10.76 4.65 10.5 4.05 10.5H3.92C2.86 10.5 2 11.36 2 12.42C2 12.8 2.11 13.17 2.32 13.48L5.78 18.67C7.17 20.75 9.5 22 12 22"}],["path",{"d":"M18.5 8.5V5.75C18.5 4.78 17.72 4 16.75 4C15.78 4 15 4.78 15 5.75V10.5"}],["path",{"d":"M15 10.5V3.75C15 2.78 14.22 2 13.25 2C12.28 2 11.5 2.78 11.5 3.75V10"}],["path",{"d":"M11.5 10V5.75C11.5 4.78 10.72 4 9.75 4C8.78 4 8 4.78 8 5.75V14"}]],"lens":[["path",{"d":"M18.5 19.12L21 21.62M20 15.12C20 12.08 17.54 9.62 14.5 9.62C11.46 9.62 9 12.08 9 15.12C9 18.16 11.46 20.62 14.5 20.62C17.54 20.62 20 18.16 20 15.12Z"}],["path",{"d":"M14.5 13.12V17.12M16.5 15.12H12.5"}],["path",{"d":"M10 3.62H14M3 10.62V14.62M6.5 21.62C4.57 21.62 3 20.05 3 18.12M17.5 3.62C19.43 3.62 21 5.19 21 7.12M3 7.12C3 5.19 4.57 3.62 6.5 3.62"}]],"minus":[["path",{"d":"M20 12L4 12"}]],"full":[["path",{"d":"M15.5 21C16.9 21 17.59 21 18.16 20.83C19.44 20.44 20.44 19.44 20.83 18.16C21 17.59 21 16.9 21 15.5M21 8.5C21 7.1 21 6.41 20.83 5.84C20.44 4.56 19.44 3.56 18.16 3.17C17.59 3 16.9 3 15.5 3M8.5 21C7.1 21 6.41 21 5.84 20.83C4.56 20.44 3.56 19.44 3.17 18.16C3 17.59 3 16.9 3 15.5M3 8.5C3 7.1 3 6.41 3.17 5.84C3.56 4.56 4.56 3.56 5.84 3.17C6.41 3 7.1 3 8.5 3"}]],"link":[["path",{"d":"M15 17H17C19.76 17 22 14.76 22 12C22 9.24 19.76 7 17 7H15M9 17H7C4.23 17 2 14.76 2 12C2 9.24 4.23 7 7 7H9"}],["path",{"d":"M8.5 12H15.5"}]],"arrowR":[["path",{"d":"M18.5 12L5 12"}],["path",{"d":"M13 18C13 18 19 13.58 19 12C19 10.42 13 6 13 6"}]],"more":[["path",{"d":"M6 12.5V12M18 12.5V12M12 12.5V12M7 12.5C7 11.95 6.56 11.5 6 11.5C5.45 11.5 5 11.95 5 12.5C5 13.05 5.45 13.5 6 13.5C6.56 13.5 7 13.05 7 12.5ZM19 12.5C19 11.95 18.56 11.5 18 11.5C17.45 11.5 17 11.95 17 12.5C17 13.05 17.45 13.5 18 13.5C18.56 13.5 19 13.05 19 12.5ZM13 12.5C13 11.95 12.56 11.5 12 11.5C11.45 11.5 11 11.95 11 12.5C11 13.05 11.45 13.5 12 13.5C12.56 13.5 13 13.05 13 12.5Z"}]],"x":[["path",{"d":"M19 19L5 5"}],["path",{"d":"M19 5L5 19"}]],"check":[["path",{"d":"M5 14L8.5 17.5L19 6.5"}]],"note":[["path",{"d":"M11.5 5C14.33 5 15.74 5 16.62 5.88C17.5 6.76 17.5 8.17 17.5 11C17.5 19 21.5 19 21.5 19H7.24C6.91 19 6.75 19 6.37 18.9C6 18.81 5.94 18.77 5.83 18.71C4.69 18.07 2.5 16.17 2.5 11C2.5 8.17 2.5 6.76 3.38 5.88C4.26 5 5.67 5 8.5 5"}],["path",{"d":"M2.5 10V16C2.5 18.83 2.5 20.24 3.38 21.12C4.26 22 5.67 22 8.5 22H11.58C14.4 22 15.82 22 16.7 21.12C17.19 20.63 17.4 19.98 17.5 19"}],["path",{"d":"M11.5 3.5V6.5C11.5 6.97 11.5 7.2 11.42 7.38C11.32 7.63 11.13 7.82 10.88 7.92C10.7 8 10.47 8 10 8C9.53 8 9.3 8 9.12 7.92C8.87 7.82 8.68 7.63 8.58 7.38C8.5 7.2 8.5 6.97 8.5 6.5V3.5C8.5 3.03 8.5 2.8 8.58 2.62C8.68 2.37 8.87 2.18 9.12 2.08C9.3 2 9.53 2 10 2C10.47 2 10.7 2 10.88 2.08C11.13 2.18 11.32 2.37 11.42 2.62C11.5 2.8 11.5 3.03 11.5 3.5Z"}]],"folderAdd":[["path",{"d":"M13 20H8C5.17 20 3.76 20 2.88 19.12C2 18.24 2 16.83 2 14V8.49C2 6.15 2 4.99 2.62 4.18C2.78 3.97 2.97 3.78 3.18 3.62C3.99 3 5.15 3 7.49 3C8.17 3 8.5 3 8.81 3.1C8.9 3.13 8.98 3.17 9.06 3.21C9.35 3.35 9.59 3.59 10.07 4.06L10.85 4.83C11.43 5.41 11.71 5.69 12.08 5.84C12.45 5.99 12.85 5.99 13.67 5.99H16C18.83 5.99 20.24 5.99 21.12 6.87C22 7.75 22 9.17 22 11.99V12.5"}],["path",{"d":"M19 15V21M22 18H16"}]],"trash":[["path",{"d":"M18.85 16.37L19.5 6H4.5L5.15 16.37C5.32 19.04 5.4 20.37 6.26 21.19C7.13 22 8.47 22 11.14 22H12.86C15.53 22 16.87 22 17.74 21.19C18.6 20.37 18.68 19.04 18.85 16.37Z"}],["path",{"d":"M16 6H21M16 6L15.38 4.34C15 3.34 14.81 2.83 14.44 2.5C14.32 2.4 14.19 2.31 14.05 2.23C13.61 2 13.07 2 12 2C10.93 2 10.39 2 9.95 2.23C9.81 2.31 9.68 2.4 9.56 2.5C9.19 2.83 9 3.34 8.62 4.34L8 6M16 6H8M3 6H8"}],["path",{"d":"M9.5 11V17M14.5 11V17"}]],"left":[["path",{"d":"M15 6C15 6 9 10.42 9 12C9 13.58 15 18 15 18"}]],"right":[["path",{"d":"M9 6C9 6 15 10.42 15 12C15 13.58 9 18 9 18"}]],"down":[["path",{"d":"M18 9C18 9 13.58 15 12 15C10.42 15 6 9 6 9"}]],"upRight":[["path",{"d":"M9 6.65C9 6.65 15.94 6.11 16.92 7.08C17.89 8.06 17.35 15 17.35 15M16.5 7.5L6.5 17.5"}]],"monitor":[["path",{"d":"M14 21H16M14 21C13.17 21 12.5 20.33 12.5 19.5V17L12 17M14 21H10M10 21H8M10 21C10.83 21 11.5 20.33 11.5 19.5V17L12 17M12 17V21"}],["path",{"d":"M16 3H8C5.17 3 3.76 3 2.88 3.88C2 4.76 2 6.17 2 9V11C2 13.83 2 15.24 2.88 16.12C3.76 17 5.17 17 8 17H16C18.83 17 20.24 17 21.12 16.12C22 15.24 22 13.83 22 11V9C22 6.17 22 4.76 21.12 3.88C20.24 3 18.83 3 16 3Z"}]],"phone":[["path",{"d":"M13.5 2H10.5C8.14 2 6.96 2 6.23 2.73C5.5 3.46 5.5 4.64 5.5 7V17C5.5 19.36 5.5 20.54 6.23 21.27C6.96 22 8.14 22 10.5 22H13.5C15.86 22 17.04 22 17.77 21.27C18.5 20.54 18.5 19.36 18.5 17V7C18.5 4.64 18.5 3.46 17.77 2.73C17.04 2 15.86 2 13.5 2Z"}],["path",{"d":"M12.12 19H12M12.25 19C12.25 19.14 12.14 19.25 12 19.25C11.86 19.25 11.75 19.14 11.75 19C11.75 18.86 11.86 18.75 12 18.75C12.14 18.75 12.25 18.86 12.25 19Z"}]],"sparkles":[["path",{"d":"M15 2L15.54 4.39C16 6.42 17.58 8 19.61 8.46L22 9L19.61 9.54C17.58 10 16 11.58 15.54 13.61L15 16L14.46 13.61C14 11.58 12.42 10 10.39 9.54L8 9L10.39 8.46C12.42 8 14 6.42 14.46 4.39L15 2Z"}],["path",{"d":"M7 12L7.38 13.71C7.71 15.16 8.84 16.29 10.29 16.62L12 17L10.29 17.38C8.84 17.71 7.71 18.84 7.38 20.29L7 22L6.62 20.29C6.29 18.84 5.16 17.71 3.71 17.38L2 17L3.71 16.62C5.16 16.29 6.29 15.16 6.62 13.71L7 12Z"}]],"loading":[["path",{"d":"M12 3V6"}],["path",{"d":"M12 18V21"}],["path",{"d":"M21 12L18 12"}],["path",{"d":"M6 12L3 12"}],["path",{"d":"M18.36 5.64L16.24 7.76"}],["path",{"d":"M7.76 16.24L5.64 18.36"}],["path",{"d":"M18.36 18.36L16.24 16.24"}],["path",{"d":"M7.76 7.76L5.64 5.64"}]]}
const ATLAS2 = "/site/atlas-sections.webp"
const SHEET2: { w: number; h: number; r: Record<string, number[]> } = {"w":1920,"h":2983,"r":{"ls-0-0":[0,0,320,313],"ls-0-1":[320,0,320,80],"ls-0-2":[640,0,320,211],"ls-0-3":[960,0,320,275],"ls-0-4":[1280,0,320,275],"ls-0-5":[1600,0,320,276],"ls-0-6":[320,80,320,307],"ls-0-7":[640,211,320,129],"ls-0-8":[960,275,320,175],"ls-0-9":[1280,275,320,100],"ls-0-10":[1600,276,320,116],"ls-1-0":[0,313,320,80],"ls-1-1":[640,340,320,164],"ls-1-2":[1280,375,320,80],"ls-1-3":[320,387,320,165],"ls-1-4":[1600,392,320,80],"ls-1-5":[0,393,320,286],"ls-1-6":[960,450,320,100],"ls-1-7":[1280,455,320,116],"ls-2-0":[1600,472,320,235],"ls-2-1":[640,504,320,80],"ls-2-2":[960,550,320,80],"ls-2-3":[320,552,320,80],"ls-2-4":[1280,571,320,80],"ls-2-5":[640,584,320,80],"ls-2-6":[960,630,320,80],"ls-2-7":[320,632,320,80],"ls-2-8":[1280,651,320,80],"ls-2-9":[640,664,320,80],"ls-2-10":[0,679,320,80],"ls-2-12":[1600,707,320,80],"ls-2-13":[960,710,320,80],"ls-2-14":[320,712,320,80],"ls-2-15":[1280,731,320,80],"ls-2-16":[640,744,320,80],"ls-2-17":[0,759,320,80],"ls-2-18":[1600,787,320,80],"ls-2-19":[960,790,320,80],"ls-2-20":[320,792,320,80],"ls-2-21":[1280,811,320,100],"ls-2-22":[640,824,320,116],"ls-3-0":[0,839,320,116],"ls-3-1":[1600,867,320,168],"ls-3-2":[960,870,320,176],"ls-3-3":[320,872,320,244],"ls-3-4":[1280,911,320,433],"ls-3-5":[640,940,320,320],"ls-3-6":[0,955,320,100],"ls-3-7":[1600,1035,320,116],"ls-4-0":[960,1046,320,339],"ls-4-1":[0,1055,320,86],"ls-4-2":[320,1116,320,155],"ls-4-3":[0,1141,320,252],"ls-4-4":[1600,1151,320,372],"ls-4-5":[640,1260,320,102],"ls-4-6":[320,1271,320,220],"ls-4-7":[1280,1344,320,157],"ls-4-8":[640,1362,320,116],"ls-6-0":[960,1385,320,80],"ls-6-1":[0,1393,320,223],"ls-6-2":[960,1465,320,120],"ls-6-3":[640,1478,320,235],"ls-6-4":[320,1491,320,141],"ls-6-5":[1280,1501,320,219],"ls-6-6":[1600,1523,320,226],"ls-6-7":[960,1585,320,80],"ls-6-8":[0,1616,320,100],"ls-6-9":[320,1632,320,119],"ls-7-0":[960,1665,320,238],"ls-7-1":[640,1713,320,116],"ls-8-0":[0,1716,320,80],"ls-8-1":[1280,1720,320,86],"ls-8-2":[1600,1749,320,152],"ls-9-0":[320,1751,320,216],"ls-9-1":[0,1796,320,276],"ls-9-2":[1280,1806,320,322],"ls-9-3":[640,1829,320,276],"ls-9-4":[1600,1901,320,294],"ls-9-5":[960,1903,320,322],"ls-9-6":[320,1967,320,367],"ls-9-7":[0,2072,320,82],"ls-9-8":[640,2105,320,175],"ls-9-9":[1280,2128,320,100],"ls-9-10":[0,2154,320,116],"ls-10-0":[1600,2195,320,216],"ls-10-1":[960,2225,320,276],"ls-10-2":[1280,2228,320,294],"ls-10-3":[0,2270,320,328],"ls-10-4":[640,2280,320,437],"ls-10-5":[320,2334,320,318],"ls-10-6":[1600,2411,320,465],"ls-10-7":[960,2501,320,482],"ls-10-8":[1280,2522,320,82],"ls-10-9":[0,2598,320,175],"ls-10-10":[1280,2604,320,100],"ls-10-11":[320,2652,320,116]}}
const FAR: { tiles: (string | number)[][]; discs: number[][]; overview: number[] } = {"tiles":[["ls-6-1",559.5,-296.0,167.3,0],["ls-8-1",559.5,-164.1,64.5,0],["ls-9-5",559.5,4.8,241.3,0],["ls-10-5",559.5,260.6,238.2,0],["ls-2-3",815.5,-776.6,60.0,0],["l-about",815.5,-580.6,300,0],["ls-3-6",815.5,-376.9,75.3,0],["ls-4-1",815.5,-290.9,64.7,0],["l-contact",815.5,-109.8,265.5,0],["ls-7-0",815.5,128.0,178.2,0],["ls-9-7",815.5,263.7,61.2,0],["ls-9-8",815.5,375.9,131.3,0],["ls-10-6",815.5,632.1,349.0,0],["ls-0-7",1071.5,-968.1,97.0,0],["ls-0-9",1071.5,-865.9,75.3,0],["ls-1-2",1071.5,-782.2,60.0,0],["ls-1-6",1071.5,-698.6,75.3,0],["ls-2-1",1071.5,-614.9,60.0,0],["ls-2-6",1071.5,-538.9,60.0,0],["ls-2-12",1071.5,-462.9,60.0,0],["l-enterprise",1071.5,-266.9,300,0],["ls-4-3",1071.5,-6.2,189.3,0],["ls-6-4",1071.5,157.2,105.5,0],["ls-7-1",1071.5,269.6,87.3,0],["ls-9-1",1071.5,432.6,206.7,0],["ls-9-10",1071.5,595.6,87.3,0],["ls-10-7",1071.5,835.9,361.3,0],["ls-0-1",1327.5,-1009.8,60.0,0],["ls-0-3",1327.5,-860.8,206.0,0],["l-customers",1327.5,-591.8,300,0],["ls-2-2",1327.5,-395.8,60.0,0],["ls-2-7",1327.5,-319.8,60.0,0],["ls-2-13",1327.5,-243.8,60.0,0],["ls-2-18",1327.5,-167.8,60.0,0],["ls-3-1",1327.5,-58.8,126.0,0],["ls-3-7",1327.5,63.9,87.3,0],["ls-4-4",1327.5,263.2,279.2,0],["ls-6-9",1327.5,463.5,89.5,0],["ls-9-0",1327.5,605.3,162.2,0],["ls-9-9",1327.5,740.1,75.3,0],["ls-10-3",1327.5,916.8,246.0,0],["l-home",1583.5,-988.6,300,0],["ls-0-6",1583.5,-707.5,230.2,0],["ls-1-4",1583.5,-546.4,60.0,0],["l-pricing",1583.5,-350.4,300,0],["ls-2-20",1583.5,-154.4,60.0,0],["ls-3-3",1583.5,-17.0,182.8,0],["ls-4-2",1583.5,148.5,116.2,0],["ls-4-6",1583.5,305.1,165.0,0],["ls-6-8",1583.5,441.3,75.3,0],["l-intake",1583.5,644.9,300,0],["ls-10-4",1583.5,974.8,327.7,0],["ls-0-0",1839.5,-977.7,234.5,0],["ls-0-4",1839.5,-741.2,206.5,0],["ls-0-10",1839.5,-578.3,87.3,0],["ls-1-5",1839.5,-411.2,214.7,0],["ls-2-9",1839.5,-257.9,60.0,0],["ls-2-15",1839.5,-181.9,60.0,0],["ls-2-21",1839.5,-98.3,75.3,0],["l-now",1839.5,105.4,300,0],["ls-4-7",1839.5,330.2,117.7,0],["l-docs",1839.5,514.2,218.2,0],["ls-9-6",1839.5,776.8,275.0,0],["ls-10-8",1839.5,960.9,61.3,0],["ls-10-11",1839.5,1051.2,87.3,0],["ls-0-2",2095.5,-947.6,158.3,0],["ls-0-5",2095.5,-748.9,207.0,0],["ls-1-1",2095.5,-567.8,123.3,0],["ls-1-7",2095.5,-446.4,87.3,0],["ls-2-5",2095.5,-356.8,60.0,0],["ls-2-10",2095.5,-280.8,60.0,0],["ls-2-17",2095.5,-204.8,60.0,0],["ls-3-0",2095.5,-115.4,86.7,0],["ls-3-5",2095.5,63.8,239.8,0],["ls-4-5",2095.5,238.0,76.5,0],["ls-6-0",2095.5,322.2,60.0,0],["ls-6-5",2095.5,450.3,164.2,0],["ls-9-2",2095.5,669.3,241.8,0],["ls-10-2",2095.5,916.5,220.5,0],["ls-0-8",2351.5,-837.7,131.3,0],["ls-1-0",2351.5,-726.0,60.0,0],["ls-1-3",2351.5,-618.2,123.5,0],["ls-2-0",2351.5,-452.5,176.0,0],["ls-2-16",2351.5,-318.5,60.0,0],["ls-2-22",2351.5,-228.8,87.3,0],["ls-3-4",2351.5,-6.8,324.7,0],["ls-4-8",2351.5,215.2,87.3,0],["ls-6-6",2351.5,359.5,169.3,0],["ls-9-4",2351.5,570.4,220.5,0],["ls-10-1",2351.5,800.0,206.7,0],["ls-2-4",2607.5,-715.8,60.0,0],["ls-2-8",2607.5,-639.8,60.0,0],["ls-2-14",2607.5,-563.8,60.0,0],["ls-2-19",2607.5,-487.8,60.0,0],["ls-3-2",2607.5,-375.7,132.2,0],["ls-4-0",2607.5,-166.6,254.0,0],["ls-6-3",2607.5,64.6,176.3,0],["ls-8-2",2607.5,225.6,113.7,0],["l-plan",2607.5,448.4,300,0],["ls-10-9",2607.5,680.1,131.3,0],["ls-6-2",2863.5,-322.1,90.3,0],["ls-6-7",2863.5,-230.9,60.0,0],["ls-8-0",2863.5,-154.9,60.0,0],["ls-9-3",2863.5,-5.6,206.7,0],["ls-10-0",2863.5,194.8,162.2,0],["ls-10-10",2863.5,329.6,75.3,0],["m-s0",-1075.0,-655.3,116.7,1],["m-s4",-1075.0,-508.9,144.2,1],["m-s6",-1075.0,-348.5,144.5,1],["m-page",-819.0,-691.0,300,1],["m-s3",-819.0,-337.0,376.0,1],["m-s1",-563.0,-620.5,60.0,1],["m-s2",-563.0,-507.8,133.3,1],["m-s5",-563.0,-382.3,85.7,1],["v-s0",-1075.0,321.3,60.0,2],["v-s2",-1075.0,440.1,145.5,2],["v-s5",-1075.0,600.0,142.3,2],["v-page",-819.0,322.1,300,2],["v-s3",-819.0,560.7,145.3,2],["v-s6",-819.0,719.9,141.0,2],["v-s1",-563.0,421.8,174.0,2],["v-s4",-563.0,576.2,102.8,2]],"discs":[[1711.5,0,1327.5],[-819.0,-495.0,435.0],[-819.0,481.2,421.2]],"overview":[894.2,0.0,0.25]}
const CURSOR = "/site/cursor.png"
const APP_W = 1280
const SHORT: Record<string, string> = { capture: "Paste once", lens: "The lens", board: "Boards", styles: "Styles", agent: "Agent" }
const ease = [0.23, 1, 0.32, 1] as const
const camEase = [0.22, 1, 0.36, 1] as const
const FULL = { at: 0, x: 0, y: 0, w: APP_W }

const chapters = [
  { id: "capture", dur: 16.5, num: "01", title: "Paste once. Watch pages land.", desc: "Pick Landing page or Whole site. A crawl reads the sitemap, then follows the site’s own links, pricing first.", ids: { row: "mim.lot", num: "mim.pea", title: "mim.zep", desc: "mim.mad" }, names: { row: "Capture Chapter", num: "Capture Chapter Number", title: "Capture Chapter Title" } },
  { id: "lens", dur: 11.6, num: "02", title: "Skim it all with the lens.", desc: "Zoom out and glide over your saves. The one under your pointer grows and its neighbours make room. Click a site to frame it.", ids: { row: undefined, num: undefined, title: undefined, desc: undefined }, names: { row: "Lens Chapter", num: "Lens Chapter Number", title: "Lens Chapter Title" } },
  { id: "board", dur: 10, num: "03", title: "Make a board of the good bits.", desc: "Put one project’s saves on a board and press G to group them.", ids: { row: "mim.san", num: "mim.ura", title: "mim.gba", desc: undefined }, names: { row: "Board Chapter", num: "Board Chapter Number", title: "Board Chapter Title" } },
  { id: "styles", dur: 11, num: "04", title: "Read the styles it really uses.", desc: "Colors, fonts, sizes, spacing, radii, shadows and transitions, ranked by how often the page uses them. Click one to copy it.", ids: { row: "mim.you", num: "mim.cvs", title: "mim.was", desc: undefined }, names: { row: "Styles Chapter", num: "Styles Chapter Number", title: "Styles Chapter Title" } },
  { id: "agent", dur: 14.5, num: "05", title: "Your agent asks. Snip answers.", desc: "Connect Claude Code, Codex, OpenCode or Cursor over MCP. Your agent finds the save and reads its section and styles.", ids: { row: "mim.sit", num: "mim.thu", title: "mim.bop", desc: undefined }, names: { row: "Agent Chapter", num: "Agent Chapter Number", title: "Agent Chapter Title" } },
]

const cams: Record<string, { at: number; x: number; y: number; w: number }[]> = {
  capture: [FULL, { at: 1.2, x: 0, y: 400, w: 640 }, { at: 5.5, x: 270, y: 110, w: 1010 }, { ...FULL, at: 12.9 }],
  lens: [FULL],
  board: [FULL, { at: 1.0, x: 640, y: 400, w: 640 }, { at: 4.0, x: 0, y: 0, w: 1120 }, { ...FULL, at: 8.9 }],
  styles: [FULL, { at: 2.45, x: 600, y: 250, w: 680 }, { at: 5.0, x: 400, y: 250, w: 880 }, { ...FULL, at: 8.7 }],
  agent: [FULL],
}
const moves: Record<string, { at: number; x?: number; y?: number; to?: string; fx?: number; fy?: number }[]> = {
  capture: [{ at: 0, x: 760, y: 470 }, { at: 0.45, to: "plus" }, { at: 1.55, to: "input", fx: 0.35 }, { at: 3.35, to: "whole", fy: 0.4 }, { at: 4.15, to: "max-10" }, { at: 4.85, to: "snip" }, { at: 5.9, x: 700, y: 640 }, { at: 13.1, x: 820, y: 520 }],
  lens: [{ at: 0, x: 600, y: 380 }],
  board: [{ at: 0, x: 700, y: 420 }, { at: 0.35, to: "boards" }, { at: 1.75, to: "newboard", fx: 0.3 }, { at: 3.5, to: "create" }, { at: 5.2, to: "tile-b0" }, { at: 6.1, to: "tile-b3" }, { at: 8.5, x: 790, y: 560 }],
  styles: [{ at: 0, x: 640, y: 420 }, { at: 0.25, to: "tile-l0" }, { at: 1.3, to: "section-0", fx: 0.7 }, { at: 2.0, to: "tab-Tokens" }, { at: 3.2, to: "sw-#f7f8f8" }, { at: 3.9, to: "sw-#8a8f98" }, { at: 4.5, to: "sw-#62666d" }, { at: 6.0, x: 1010, y: 640 }],
  agent: [{ at: 0, x: 900, y: 560 }],
}
const taps: Record<string, number[]> = { capture: [1.15, 2.05, 3.95, 4.55, 5.35], lens: [5.2], board: [0.95, 2.3, 3.95, 5.7, 6.6], styles: [0.8, 2.5, 5.0], agent: [] }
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

function camAt(ch: string, t: number) {
  let k = FULL
  for (const c of cams[ch]) if (t >= c.at) k = c
  return k
}

function Cursor({ ch, t, hidden, root, follow }: { ch: string; t: number; hidden: boolean; root: React.RefObject<HTMLDivElement | null>; follow?: { x: number; y: number } }) {
  const pts = moves[ch]
  let i = 0
  pts.forEach((w, j) => {
    if (t >= w.at) i = j
  })
  const [p, setP] = useState({ x: 640, y: 400 })
  useIsoLayoutEffect(() => {
    const w = moves[ch][i]
    if (!w.to) return setP({ x: w.x ?? 640, y: w.y ?? 400 })
    const el = root.current?.querySelector(`[data-cursor="${w.to}"]`)
    const r = root.current?.getBoundingClientRect()
    if (!el || !r) return
    const b = el.getBoundingClientRect()
    const k = r.width / APP_W
    setP({ x: (b.left - r.left + b.width * (w.fx ?? 0.5)) / k, y: (b.top - r.top + b.height * (w.fy ?? 0.55)) / k })
  }, [ch, i, root])
  const ring = taps[ch].find((c) => t >= c && t < c + 0.45)
  const pressing = taps[ch].some((c) => t >= c && t < c + 0.16)
  return (
    <motion.div initial={false} animate={{ x: follow ? follow.x : p.x, y: follow ? follow.y : p.y, opacity: hidden ? 0 : 1 }} transition={follow ? { x: { duration: 0.1, ease: "linear" }, y: { duration: 0.1, ease: "linear" }, opacity: { duration: 0.2 } } : { x: { duration: 0.62, ease: camEase }, y: { duration: 0.62, ease: camEase }, opacity: { duration: 0.2 } }} className="pointer-events-none absolute left-0 top-0 z-[999]">
      <AnimatePresence>
        {ring !== undefined && <motion.div key={ring} initial={{ scale: 0.3, opacity: 0.55 }} animate={{ scale: 1.5, opacity: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.45, ease: camEase }} className="absolute -left-4 -top-4 size-8 rounded-full border-2 [border-color:var(--ink-12)]" />}
      </AnimatePresence>
      <motion.img src={CURSOR} alt="" draggable={false} animate={{ scale: pressing ? 0.86 : 1 }} transition={{ duration: 0.12 }} className="block h-[31.5px] w-7 max-w-none origin-top-left select-none [image-rendering:pixelated]" />
    </motion.div>
  )
}

const PROMPT = "Build our pricing page like the linear.app one I saved in Snip"
const SENT = 3.7
const DONE = 11.6
const spin = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"]

const cliRows = [
  { at: 4.3, name: "snip - search_references", mcp: true, args: '(query: "pricing", domain: "linear.app")', out: "1 reference · linear.app · 10 pages, saved Nov 30", act: "Searching your saves", target: "chip" },
  { at: 5.9, name: "snip - get_page", mcp: true, args: '(url: "linear.app/pricing")', out: "Pricing – Linear · 23 sections · screenshot attached", act: "Reading linear.app/pricing", target: "pricing" },
  { at: 7.5, name: "snip - get_page_styles", mcp: true, args: '(selector_contains: "toggle")', out: "button.toggle · #5e6ad2 · radius 9999px · Inter Variable", act: "Reading its styles", target: "pricing" },
  { at: 9.1, name: "Read", mcp: false, args: "(src/app/pricing/page.tsx)", out: "Read 64 lines", act: "Reading files", target: "" },
  { at: 10.2, name: "Update", mcp: false, args: "(src/app/pricing/page.tsx)", out: "Added 4 plan cards, a monthly/yearly toggle and the #5e6ad2 accent", act: "Editing page.tsx", target: "" },
]

function Cli({ t, on, up, peekY }: { t: number; on: boolean; up: boolean; peekY: number }) {
  const typed = on ? PROMPT.slice(0, Math.max(0, Math.floor((t - 1.1) * 27))) : ""
  const sent = on && t >= SENT
  const done = on && t >= DONE
  const rows = cliRows.filter((r) => on && t >= r.at)
  const current = rows[rows.length - 1]
  const glyph = spin[Math.floor(t / 0.12) % spin.length]
  const logRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const [shift, setShift] = useState(0)
  useIsoLayoutEffect(() => {
    const box = logRef.current
    const inner = innerRef.current
    if (!box || !inner) return
    const measure = () => setShift(Math.max(0, inner.offsetHeight - box.clientHeight))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(inner)
    ro.observe(box)
    return () => ro.disconnect()
  }, [])
  return (
    <motion.div
      initial={false}
      animate={{ y: up ? 0 : peekY }}
      transition={{ duration: 0.75, ease: camEase }}
      className="absolute right-6 bottom-6 z-20 flex w-[clamp(300px,36cqw,400px)] h-[min(480px,calc(100cqh_-_228px))] flex-col overflow-hidden rounded-xl [background-color:var(--night-panel)] shadow-[0_0_0_1px_var(--night-line),0_2px_6px_rgb(0_0_0/0.25),0_28px_70px_rgb(0_0_0/0.35)]"
    >
      <div className="relative flex h-8 shrink-0 items-center border-b [border-color:var(--night-line)] px-3">
        <div className="flex items-center gap-[7px]">
          <div className="size-[11px] rounded-full [background-color:var(--video-red)]" />
          <div className="size-[11px] rounded-full [background-color:var(--video-yellow)]" />
          <div className="size-[11px] rounded-full [background-color:var(--play-mint)]" />
        </div>
        <span className="absolute inset-x-16 truncate text-center [font-family:var(--font-sans)] text-xs font-medium [color:var(--night-muted)]">{sent ? "✳ Pricing page · acme-site" : "✳ Claude Code · acme-site"}</span>
      </div>
      <div ref={logRef} className="relative min-h-0 flex-1 overflow-hidden">
        <motion.div ref={innerRef} animate={{ y: -shift }} transition={{ duration: 0.25, ease: camEase }} className="flex flex-col gap-2.5 px-4 pt-3.5 pb-3 [font-family:var(--play-mono)] text-[12px] leading-[1.55] [color:var(--night-text)]">
          <div className="flex flex-col gap-0.5 rounded-md border [border-color:var(--cli-claude)] px-3 py-2">
            <span>
              <span className="[color:var(--cli-claude)]">✻</span> Welcome to <span className="font-bold">Claude Code</span>
            </span>
            <span className="[color:var(--night-muted)]">
              <span className="[color:var(--green-9)]">●</span> snip MCP · connected
            </span>
            <span className="[color:var(--night-muted)]">cwd: ~/acme-site</span>
          </div>
          {sent && (
            <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }} className="w-fit max-w-full rounded-sm px-1.5 [background-color:var(--night-line)]">
              <span className="[color:var(--night-muted)]">&gt; </span>
              {PROMPT}
            </motion.div>
          )}
          {on && t >= 4.1 && (
            <motion.span initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="[color:var(--night-muted)]">
              ✻ Thought for 1s
            </motion.span>
          )}
          {rows.map((r) => {
            const running = t < r.at + 0.75
            return (
              <motion.div key={r.name + r.at} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }} className="flex flex-col">
                <div className="flex gap-2">
                  <motion.span animate={{ opacity: running ? [1, 0.25, 1] : 1 }} transition={running ? { duration: 0.8, repeat: Infinity } : { duration: 0.2 }} data-running={running} className="shrink-0 [color:var(--green-9)] data-[running=true]:[color:var(--night-muted)]">
                    ⏺
                  </motion.span>
                  <span className="min-w-0">
                    <span className="font-bold">{r.name}</span>
                    {r.mcp && <span className="[color:var(--night-muted)]"> (MCP)</span>}
                    <span className="[color:var(--night-muted)]">{r.args}</span>
                  </span>
                </div>
                <div className="flex gap-2 pl-[5px] [color:var(--night-muted)]">
                  <span className="shrink-0">⎿</span>
                  <span className="min-w-0">{running ? "Running…" : r.out}</span>
                </div>
              </motion.div>
            )
          })}
          {sent && !done && (
            <motion.div layout initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex gap-2 [color:var(--cli-claude)]">
              <span className="w-3 shrink-0 text-center">{glyph}</span>
              <span>
                Working · {current ? current.act : "Thinking"} <span className="[color:var(--night-muted)]">(esc to interrupt)</span>
              </span>
            </motion.div>
          )}
          {done && (
            <>
              <motion.span initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="[color:var(--night-muted)]">
                ✻ Worked for 9s
              </motion.span>
              <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, delay: 0.25 }} className="flex gap-2">
                <span className="shrink-0">⏺</span>
                <span>Your pricing page now follows the linear.app save: four plans, a yearly toggle and the same accent.</span>
              </motion.div>
            </>
          )}
        </motion.div>
      </div>
      <div className="shrink-0 px-3 pb-2.5 [font-family:var(--play-mono)] text-[12px] leading-[1.55]">
        <div className="flex min-h-[38px] items-start rounded-md border [border-color:var(--night-line)] px-2.5 py-2 [color:var(--night-text)]">
          <span className="mr-1.5 [color:var(--night-muted)]">&gt;</span>
          <span className="min-w-0 break-words">
            {sent ? "" : typed}
            <motion.span animate={{ opacity: [1, 1, 0, 0] }} transition={{ duration: 1.05, repeat: Infinity, times: [0, 0.5, 0.5, 1] }} className="ml-px inline-block h-[14px] w-[7px] translate-y-[2px] [background-color:var(--night-text)]" />
          </span>
        </div>
        <span className="mt-1.5 block truncate [color:var(--play-lilac)]">▸▸ accept edits on <span className="[color:var(--night-muted)]">(shift+tab to cycle)</span></span>
      </div>
    </motion.div>
  )
}

const PATHS = ["/", "/customers", "/pricing", "/about", "/enterprise", "/now", "/contact", "/docs", "/intake", "/plan"]
const PAGE_IMG = ["l-home", "l-customers", "l-pricing", "l-about", "l-enterprise", "l-now", "l-contact", "l-docs", "l-intake", "l-plan"]
const SAVED = [16, 28, 37, 61, 70, 80, 91, 94, 98, 110, 123]
const CRAWL = 6.0
const STEP = 0.6

const homeTiles = [
  { id: "v3", img: "v-s3", site: "vercel", x: -112, y: 72 },
  { id: "v4", img: "v-s4", site: "vercel", x: -112, y: 233.5 },
  { id: "v6", img: "v-s6", site: "vercel", x: -112, y: 352.5 },
  { id: "v0", img: "v-s0", site: "vercel", x: -112, y: 509.5 },
  { id: "v5", img: "v-s5", site: "vercel", x: -112, y: 585.5 },
  { id: "vp", img: "v-page", site: "vercel", x: 264, y: -36, page: true },
  { id: "v1", img: "v-s1", site: "vercel", x: 264, y: 546 },
  { id: "v2", img: "v-s2", site: "vercel", x: 264, y: 736 },
  { id: "m5", img: "m-s5", site: "mistral", x: 520, y: 40 },
  { id: "m0", img: "m-s0", site: "mistral", x: 520, y: 142 },
  { id: "m4", img: "m-s4", site: "mistral", x: 520, y: 546 },
  { id: "m1", img: "m-s1", site: "mistral", x: 520, y: 706 },
  { id: "m3", img: "m-s3", site: "mistral", x: 776, y: -112 },
  { id: "mp", img: "m-page", site: "mistral", x: 776, y: 546, page: true },
]
const landingTiles = [
  { id: "l0", img: "l-home", site: "linear", path: "", x: 1032, y: 24, page: true, n: 1 },
  { id: "l1", img: "l-customers", site: "linear", path: " / customers", x: 1032, y: 340, page: true, n: 2 },
  { id: "l2", img: "l-pricing", site: "linear", path: " / pricing", x: 1032, y: 656, page: true, n: 3 },
]
const SITES: Record<string, string> = { vercel: "vercel.com", mistral: "mistral.ai", linear: "linear.app" }

const boardTiles = [
  { id: "b0", img: "l-pricing", site: "linear", path: " / pricing", x: 268, y: 243 },
  { id: "b1", img: "v-page", site: "vercel", path: "", x: 524, y: 243 },
  { id: "b2", img: "m-page", site: "mistral", path: "", x: 780, y: 243 },
  { id: "b3", img: "l-home", site: "linear", path: "", x: 268, y: 412 },
]

const scopeTiles = PAGE_IMG.map((img, i) => ({ id: "s" + i, img, path: PATHS[i], x: 8 + (i % 5) * 256, y: i < 5 ? 84 : 400, target: i === 2 ? "pricing" : "" }))

const swatches = ["#f7f8f8", "#8a8f98", "#62666d", "#d0d6e0", "#ffffff14", "#e2e4e7", "#5e6ad2", "#ffdf9f", "#ffffff05", "#ffffff0d"]
const sectionRows = [
  { label: "The product development system for teams and agents", size: "1440 × 1407", img: "lh-t0" },
  { label: "Section 2", size: "1440 × 189", img: "lh-t1" },
  { label: "A new species of product tool. Purpose-built for modern team", size: "1440 × 950", img: "lh-t2" },
  { label: "Intake and integrations", size: "1440 × 1236", img: "lh-t3" },
  { label: "Planning and monitoring", size: "1440 × 1239", img: "lh-t4" },
  { label: "AI and automations", size: "1440 × 1242", img: "lh-t5" },
]

function typed(text: string, t: number, start: number, cps = 13) {
  return text.slice(0, Math.max(0, Math.min(text.length, Math.floor((t - start) * cps))))
}

function tileH(img: string, page?: boolean) {
  const [, , w, h] = SHEET.r[img]
  return page ? Math.min(300, Math.max(150, (240 * h) / w)) : 240 / Math.min(4, Math.max(0.4, w / h))
}

function Lights() {
  return (
    <div className="absolute left-[18px] top-[26px] z-[70] flex gap-2">
      <div className="size-3 rounded-full [background-color:var(--video-red)] shadow-[inset_0_0_0_0.5px_rgb(0_0_0/0.15)]" />
      <div className="size-3 rounded-full [background-color:var(--video-yellow)] shadow-[inset_0_0_0_0.5px_rgb(0_0_0/0.15)]" />
      <div className="size-3 rounded-full [background-color:var(--play-mint)] shadow-[inset_0_0_0_0.5px_rgb(0_0_0/0.15)]" />
    </div>
  )
}

function Fav({ site }: { site: string }) {
  return <span className="block size-4 shrink-0 rounded-[4px]" style={shot("fav-" + site)} />
}

function Account() {
  return (
    <div className="flex h-10 items-center gap-1.5 rounded-full p-1 [background-color:color-mix(in_oklab,var(--control)_90%,transparent)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] backdrop-blur-md">
      <div className="grid size-8 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] hover:[color:var(--ink-12)]">
        <span className="size-4">
          <Icon d={IC.mcp} />
        </span>
      </div>
      <div className="grid size-8 place-items-center rounded-full text-[12px] uppercase [background-color:var(--ink-3)] [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-4)]">s</div>
    </div>
  )
}

function HomeBar() {
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 z-50 grid grid-cols-[minmax(0,1fr)_384px_minmax(0,1fr)] items-center gap-3 px-6 py-3 *:pointer-events-auto">
      <div />
      <div className="flex h-10 w-full items-center gap-2 rounded-full px-3 [background-color:color-mix(in_oklab,var(--control)_90%,transparent)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] backdrop-blur-md">
        <span className="size-3.5 shrink-0 [color:var(--ink-9)]">
          <Icon d={IC.search} />
        </span>
        <span className="flex-1 [color:var(--ink-10)]">Search saves</span>
        <span className="grid h-5 min-w-5 place-items-center rounded-[4px] px-1 text-[12px] [background-color:var(--ink-3)] [color:var(--ink-10)]">/</span>
      </div>
      <div className="flex justify-self-end">
        <Account />
      </div>
    </div>
  )
}

function ScopeBar() {
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 z-50 grid grid-cols-[minmax(0,1fr)_384px_minmax(0,1fr)] items-center gap-3 px-6 py-3 *:pointer-events-auto">
      <div className="flex min-w-0 pl-[70px]">
        <div className="flex h-10 items-center gap-1.5 rounded-full pr-4 pl-3 [background-color:color-mix(in_oklab,var(--control)_90%,transparent)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] backdrop-blur-md transition-colors duration-150 hover:[background-color:var(--ink-2)]">
          <span className="size-4 shrink-0 [color:var(--ink-10)]">
            <Icon d={IC.left} />
          </span>
          All saves
        </div>
      </div>
      <div className="flex h-10 w-full items-center gap-2 rounded-full px-3 [background-color:color-mix(in_oklab,var(--control)_90%,transparent)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] backdrop-blur-md">
        <span data-cursor="chip" className="-ml-1.5 flex h-7 shrink-0 items-center rounded-full pr-1 text-[12px] [background-color:var(--ink-3)]">
          <span className="flex h-full items-center gap-1.5 rounded-full px-1.5 transition-colors duration-150 hover:[background-color:var(--ink-4)]">
            <Fav site="linear" />
            linear.app
            <span className="size-3 shrink-0 [color:var(--ink-10)]">
              <Icon d={IC.down} />
            </span>
          </span>
          <span className="grid size-5 place-items-center rounded-full [color:var(--ink-10)] hover:[background-color:var(--ink-5)]">
            <span className="size-3">
              <Icon d={IC.x} />
            </span>
          </span>
        </span>
        <span className="flex-1 truncate text-[13px] [color:var(--ink-10)]">Search linear.app</span>
        <span className="grid h-5 min-w-5 place-items-center rounded-[4px] px-1 text-[12px] [background-color:var(--ink-3)] [color:var(--ink-10)]">/</span>
      </div>
      <div className="flex items-center gap-2 justify-self-end">
        <div className="flex h-10 items-center gap-1.5 rounded-full pr-3.5 pl-3 [background-color:color-mix(in_oklab,var(--control)_90%,transparent)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] backdrop-blur-md transition-colors duration-150 hover:[background-color:var(--ink-2)]">
          <span className="size-3.5 [color:var(--ink-10)]">
            <Icon d={IC.sparkles} />
          </span>
          Select
        </div>
        <Account />
      </div>
    </div>
  )
}

function Dock({ mode, plusOpen, boardsOpen }: { mode: string; plusOpen?: boolean; boardsOpen?: boolean }) {
  const filters = mode === "scope" ? [["grid", "All", "107"], ["file", "Pages", "10"], ["sections", "Sections", "97"], ["play", "Animations", "57"], ["palette", "Tokens", ""]] : [["grid", "All", ""], ["globe", "Websites", ""], ["file", "Pages", ""], ["sections", "Sections", ""], ["play", "Animations", ""], ["image", "Images", ""]]
  const on = mode === "scope" ? "Pages" : "All"
  return (
    <div className="flex h-12 shrink-0 items-center gap-0.5 rounded-full p-1 [background-color:var(--control)] shadow-[0_0_0_1px_rgb(33_32_28/0.08),0_1px_2px_0_rgb(33_32_28/0.12),0_4px_8px_-4px_rgb(33_32_28/0.16)]">
      {mode !== "board" && (
        <>
          <div data-cursor="plus" data-open={!!plusOpen} className="grid size-10 shrink-0 place-items-center rounded-full [background-color:var(--ink-3)] [color:var(--ink-12)] transition-colors duration-150 hover:[background-color:var(--ink-4)] data-[open=true]:[background-color:var(--ink-4)]">
            <motion.span animate={{ rotate: plusOpen ? 45 : 0 }} transition={{ duration: 0.2 }} className="block size-[18px]">
              <Icon d={IC.plus} />
            </motion.span>
          </div>
          <span className="mx-1 h-5 w-px shrink-0 [background-color:var(--ink-5)]" />
        </>
      )}
      {filters.map(([icon, label, count]) => (
        <div key={label} data-on={label === on} className="flex h-10 shrink-0 items-center gap-1.5 rounded-full px-3 whitespace-nowrap [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] hover:[color:var(--ink-12)] data-[on=true]:[background-color:var(--ink-12)] data-[on=true]:[color:var(--ink-1)]">
          <span className="size-[18px] shrink-0">
            <Icon d={IC[icon]} />
          </span>
          {label}
          {count && (
            <span data-on={label === on} className="tabular-nums [color:var(--ink-9)] data-[on=true]:[color:inherit] data-[on=true]:opacity-60">
              {count}
            </span>
          )}
        </div>
      ))}
      <span className="mx-1 h-5 w-px shrink-0 [background-color:var(--ink-5)]" />
      <div data-cursor="boards" data-open={!!boardsOpen} className="grid size-10 shrink-0 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)] hover:[color:var(--ink-12)] data-[open=true]:[background-color:var(--ink-3)] data-[open=true]:[color:var(--ink-12)]">
        <span className="size-[18px]">
          <Icon d={IC.layers} />
        </span>
      </div>
    </div>
  )
}

function BottomBar({ mode, saved, plusOpen, boardsOpen, zoom }: { mode: string; saved?: number; plusOpen?: boolean; boardsOpen?: boolean; zoom?: string }) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-50 grid grid-cols-[minmax(max-content,1fr)_auto_minmax(max-content,1fr)] items-end gap-3 px-6 pb-6 *:pointer-events-auto">
      <div className="flex justify-start">
        {mode === "home" && (
          <div className="flex h-12 items-center rounded-full px-5 whitespace-nowrap tabular-nums [background-color:var(--control)] [color:var(--ink-11)] shadow-[0_0_0_1px_rgb(33_32_28/0.08),0_1px_2px_0_rgb(33_32_28/0.12),0_4px_8px_-4px_rgb(33_32_28/0.16)]">{saved} saved</div>
        )}
      </div>
      <Dock mode={mode} plusOpen={plusOpen} boardsOpen={boardsOpen} />
      <div className="flex justify-end">
        <div className="flex h-12 shrink-0 items-center gap-0.5 rounded-full p-1 [background-color:var(--control)] shadow-[0_0_0_1px_rgb(33_32_28/0.08),0_1px_2px_0_rgb(33_32_28/0.12),0_4px_8px_-4px_rgb(33_32_28/0.16)]">
          {mode !== "board" && (
            <>
              <div className="grid size-10 place-items-center rounded-full [background-color:var(--ink-4)] [color:var(--ink-12)]">
                <span className="size-[18px]">
                  <Icon d={IC.cursor} w={1.5} />
                </span>
              </div>
              <div className="grid size-10 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)]">
                <span className="size-[18px]">
                  <Icon d={IC.hand} w={1.5} />
                </span>
              </div>
              <span className="mx-1 h-5 w-px shrink-0 [background-color:var(--ink-5)]" />
            </>
          )}
          {mode === "home" && (
            <>
              <div className="grid size-10 place-items-center rounded-full [background-color:var(--ink-4)] [color:var(--ink-12)]">
                <span className="size-[18px]">
                  <Icon d={IC.lens} w={1.5} />
                </span>
              </div>
              <span className="mx-1 h-5 w-px shrink-0 [background-color:var(--ink-5)]" />
            </>
          )}
          <div className="grid size-10 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)]">
            <span className="size-[18px]">
              <Icon d={IC.minus} />
            </span>
          </div>
          <div className="grid h-10 w-12 place-items-center rounded-full tabular-nums transition-colors duration-150 hover:[background-color:var(--ink-3)]">{zoom ?? "100%"}</div>
          <div className="grid size-10 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)]">
            <span className="size-[18px]">
              <Icon d={IC.plus} />
            </span>
          </div>
          <div className="grid size-10 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)]">
            <span className="size-4">
              <Icon d={IC.full} />
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}

function Fades({ board }: { board?: boolean }) {
  return (
    <>
      <div data-board={!!board} className="pointer-events-none absolute inset-x-0 top-0 z-10 h-20 bg-linear-to-b from-(--ground) to-transparent data-[board=true]:h-[120px]" />
      <div data-board={!!board} className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-24 bg-linear-to-t from-(--ground) to-transparent data-[board=true]:h-[140px]" />
    </>
  )
}

function Tile({ tile, h, chip, grow }: { tile: { id: string; img: string; site: string; path?: string; x: number; y: number; page?: boolean }; h: number; chip: string; grow?: boolean }) {
  const fade = tile.page && SHEET.r[tile.img][3] >= 600
  return (
    <motion.div
      data-cursor={"tile-" + tile.id}
      data-fade={!!fade}
      initial={grow ? { opacity: 0, scale: 0.92 } : false}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.45, ease }}
      className="group absolute w-[240px] overflow-hidden rounded-md [background-color:var(--ink-3)] shadow-[0_0_0_1px_rgb(33_32_28/0.07),0_1px_2px_0_rgb(33_32_28/0.12),0_3px_4px_-2px_rgb(33_32_28/0.08)]"
      style={{ left: tile.x, top: tile.y, height: h }}
    >
      <div data-fade={!!fade} className="size-full bg-no-repeat data-[fade=true]:[mask-image:linear-gradient(to_bottom,#000_78%,transparent)]" style={shot(tile.img)} />
      <div className="pointer-events-none absolute inset-0 bg-black/0 transition-colors duration-150 group-hover:bg-black/[0.03]" />
      <div className="absolute inset-x-2 bottom-2 flex translate-y-1 opacity-0 transition-[opacity,translate] duration-200 group-hover:translate-y-0 group-hover:opacity-100">
        <span className="flex h-7 max-w-full items-center gap-1.5 rounded-full pr-2 pl-1.5 text-[12px] [background-color:var(--control)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)]">
          <Fav site={tile.site} />
          <span className="truncate">
            {chip}
            <span className="[color:var(--ink-10)]">{tile.path}</span>
          </span>
          <span className="size-3 shrink-0 [color:var(--ink-10)]">
            <Icon d={IC.right} />
          </span>
        </span>
      </div>
    </motion.div>
  )
}

function HomeCanvas({ landed }: { landed: number }) {
  return (
    <div className="absolute inset-0 overflow-hidden">
      {homeTiles.map((tile) => (
        <Tile key={tile.id} tile={tile} h={tileH(tile.img, tile.page)} chip={SITES[tile.site]} />
      ))}
      {landingTiles
        .filter((tile) => landed >= tile.n)
        .map((tile) => (
          <Tile key={tile.id} tile={tile} h={tileH(tile.img, true)} chip="linear.app" grow />
        ))}
      <Fades />
    </div>
  )
}

function AddPopover({ text, whole, ten, caret }: { text: string; whole: boolean; ten: boolean; caret: boolean }) {
  return (
    <motion.div initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.12 } }} transition={{ duration: 0.15, ease }} className="absolute bottom-[88px] left-[94px] z-[55] flex w-[456px] origin-bottom flex-col gap-2 rounded-xl p-2 [background-color:var(--card)] shadow-[0_0_0_1px_rgb(33_32_28/0.08),0_1px_2px_0_rgb(33_32_28/0.12),0_4px_8px_-4px_rgb(33_32_28/0.16)]">
      <div data-cursor="input" className="flex h-11 items-center gap-2.5 rounded-xl pr-1.5 pl-3.5 [background-color:var(--ink-3)]">
        <span className="size-4 shrink-0 [color:var(--ink-10)]">
          <Icon d={IC.link} />
        </span>
        <span className="flex min-w-0 flex-1 items-center text-sm">
          {text ? <span className="[color:var(--ink-12)]">{text}</span> : !caret && <span className="[color:var(--ink-10)]">Paste a link</span>}
          {caret && <motion.span animate={{ opacity: [1, 1, 0, 0] }} transition={{ duration: 1, repeat: Infinity, times: [0, 0.5, 0.5, 1] }} className="ml-px h-4 w-px [background-color:var(--ink-12)]" />}
          {caret && !text && <span className="[color:var(--ink-10)]">Paste a link</span>}
        </span>
        <div data-cursor="snip" className="flex h-8 shrink-0 items-center gap-1.5 rounded-md px-3 text-[13px] tracking-[-0.01em] [background-color:var(--ink-12)] [color:var(--ink-1)] shadow-[0_0_0_1px_var(--card)] transition-colors duration-150 hover:[background-color:color-mix(in_oklab,var(--ink-12)_90%,var(--ink-1))]">
          Snip
          <span className="size-3.5">
            <Icon d={IC.arrowR} />
          </span>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <div data-on={!whole} className="flex items-start gap-2.5 rounded-xl p-2.5 shadow-[0_0_0_1px_var(--ink-5)] transition-[background-color,box-shadow] duration-150 hover:[background-color:var(--ink-2)] data-[on=true]:[background-color:var(--ink-2)] data-[on=true]:shadow-[0_0_0_1.5px_var(--ink-12)]">
          <span className="mt-0.5 size-4 shrink-0 [color:var(--ink-11)]">
            <Icon d={IC.file} />
          </span>
          <span className="flex flex-col gap-0.5">
            <span className="text-[13px] leading-5 [color:var(--ink-12)]">Landing page</span>
            <span className="text-[12px] leading-4 [color:var(--ink-10)]">Just the page you paste</span>
          </span>
        </div>
        <div data-cursor="whole" data-on={whole} className="flex items-start gap-2.5 rounded-xl p-2.5 shadow-[0_0_0_1px_var(--ink-5)] transition-[background-color,box-shadow] duration-150 hover:[background-color:var(--ink-2)] data-[on=true]:[background-color:var(--ink-2)] data-[on=true]:shadow-[0_0_0_1.5px_var(--ink-12)]">
          <span className="mt-0.5 size-4 shrink-0 [color:var(--ink-11)]">
            <Icon d={IC.globe} />
          </span>
          <span className="flex flex-col gap-0.5">
            <span className="text-[13px] leading-5 [color:var(--ink-12)]">Whole site</span>
            <span className="text-[12px] leading-4 [color:var(--ink-10)]">Follow its links and save every page</span>
          </span>
        </div>
      </div>
      {whole && (
        <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 32 }} transition={{ duration: 0.2, ease }} className="flex items-center justify-between overflow-hidden px-1 text-[12px] [color:var(--ink-11)]">
          Up to
          <div className="flex h-8 items-center rounded-full p-0.5 [background-color:var(--ink-3)]">
            {["10", "25", "50", "100"].map((n) => (
              <span key={n} data-cursor={"max-" + n} data-on={n === (ten ? "10" : "25")} className="grid h-7 min-w-9 place-items-center rounded-full px-2 tabular-nums [color:var(--ink-11)] data-[on=true]:[background-color:var(--control)] data-[on=true]:[color:var(--ink-12)] data-[on=true]:shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)]">
                {n}
              </span>
            ))}
          </div>
        </motion.div>
      )}
      <div className="my-0.5 h-px [background-color:var(--ink-4)]" />
      <div className="flex items-center gap-1">
        <div className="flex h-8 items-center gap-2 rounded-full px-2.5 [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)]">
          <span className="size-4">
            <Icon d={IC.image} />
          </span>
          Upload images
        </div>
        <div className="grid size-8 place-items-center rounded-full [color:var(--ink-10)] transition-colors duration-150 hover:[background-color:var(--ink-3)]">
          <span className="size-4">
            <Icon d={IC.more} />
          </span>
        </div>
        <span className="ml-auto pr-1 text-[12px] [color:var(--ink-10)]">PNG, JPG, WebP or GIF</span>
      </div>
    </motion.div>
  )
}

function CrawlCard({ t }: { t: number }) {
  const n = Math.min(10, Math.floor((t - CRAWL) / STEP) + 1)
  const ready = t >= CRAWL + STEP * 10
  const starting = t < CRAWL
  const landed = ready ? 10 : Math.max(0, n - 1)
  const pct = ready ? 100 : Math.floor(((n - 1) / 10) * 1000) / 10
  const recent = Array.from({ length: Math.min(2, landed) }, (_, i) => landed - Math.min(2, landed) + i)
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 6, transition: { duration: 0.3 } }} transition={{ duration: 0.3, ease }} className="absolute top-[400px] left-[640px] z-20 flex w-max -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-3">
      <div data-cursor="crawl" className="w-[520px] rounded-xl p-2 [background-color:var(--card)] shadow-[0_0_0_1px_rgb(33_32_28/0.07),0_1px_2px_0_rgb(33_32_28/0.14),0_6px_8px_-4px_rgb(33_32_28/0.14)]">
        {starting ? (
          <div className="flex h-9 items-center gap-2 px-1.5 [color:var(--ink-10)]">
            <motion.span animate={{ rotate: 360 }} transition={{ duration: 1.2, repeat: Infinity, ease: "linear" }} className="block size-3.5">
              <Icon d={IC.loading} />
            </motion.span>
            Starting…
          </div>
        ) : ready ? (
          <div className="flex items-center gap-2 px-1.5 py-1">
            <span className="grid size-5 shrink-0 place-items-center rounded-full [background-color:var(--green-3)] [color:var(--green-11)]">
              <span className="size-3">
                <Icon d={IC.check} />
              </span>
            </span>
            <span className="truncate [color:var(--ink-12)]">Saved 10 pages from linear.app</span>
            <span className="ml-auto grid h-7 place-items-center rounded-full px-3 [background-color:var(--control)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)]">View</span>
          </div>
        ) : (
          <div className="flex flex-col gap-2 px-1.5 py-1">
            <div className="flex min-h-7 items-center gap-2">
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <span className="truncate [color:var(--ink-12)]">Crawling linear.app</span>
                <span className="shrink-0 tabular-nums [color:var(--ink-10)]">{n} of 10 pages</span>
              </span>
              <span className="ml-auto inline-flex items-center gap-1">
                <span className="inline-flex h-7 items-center gap-1.5 rounded-full px-3 [background-color:var(--control)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] transition-colors duration-150 hover:[background-color:var(--ink-2)]">
                  <span className="size-3.5">
                    <Icon d={IC.pause} />
                  </span>
                  Pause
                </span>
                <span className="inline-flex h-7 items-center gap-1.5 rounded-full px-3 [background-color:var(--control)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] transition-colors duration-150 hover:[background-color:var(--ink-2)]">
                  <span className="size-3.5">
                    <Icon d={IC.x} />
                  </span>
                  Cancel
                </span>
              </span>
            </div>
            <div className="h-1 overflow-hidden rounded-full [background-color:var(--ink-4)]">
              {pct > 0 && <motion.div initial={false} animate={{ width: Math.max(4, pct) + "%" }} transition={{ duration: 0.3, ease }} className="h-full rounded-full [background-color:var(--ink-12)]" />}
            </div>
          </div>
        )}
      </div>
      {!starting && !ready && (
        <div className="flex gap-2">
          {recent.map((i) => (
            <motion.div key={i} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.3 }} className="relative h-[105px] w-[168px] shrink-0 overflow-hidden rounded-md [background-color:var(--card)] shadow-[0_0_0_1px_rgb(33_32_28/0.07),0_1px_2px_0_rgb(33_32_28/0.12),0_3px_4px_-2px_rgb(33_32_28/0.08)]">
              <div className="size-full" style={shot(PAGE_IMG[i], 1.6)} />
              <span className="absolute bottom-1.5 left-1.5 flex h-6 items-center gap-1 rounded-full pr-2 pl-1.5 text-[12px] [background-color:var(--control)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)]">
                <span className="size-3 shrink-0">
                  <Icon d={IC.check} />
                </span>
                {PATHS[i]}
              </span>
            </motion.div>
          ))}
          <motion.div key={"now" + n} animate={{ opacity: [1, 0.7, 1] }} transition={{ duration: 1.2, repeat: Infinity }} className="flex h-[105px] w-[168px] shrink-0 items-center justify-center rounded-md px-3 text-[12px] [background-color:var(--ink-3)] [color:var(--ink-11)]">
            {PATHS[n - 1]}
          </motion.div>
          {10 - n > 0 && <div className="flex h-[105px] w-[168px] shrink-0 items-center justify-center rounded-md px-3 text-[12px] [background-color:var(--ink-3)] [color:var(--ink-11)]">{10 - n} more queued</div>}
        </div>
      )}
    </motion.div>
  )
}

function CaptureScene({ t }: { t: number }) {
  const open = t >= 1.25 && t < 5.45
  const n = t < CRAWL ? 0 : Math.min(10, Math.floor((t - CRAWL) / STEP) + 1)
  const landed = t >= CRAWL + STEP * 10 ? 10 : Math.max(0, n - 1)
  return (
    <div className="absolute inset-0">
      <HomeCanvas landed={landed} />
      <Lights />
      <HomeBar />
      <BottomBar mode="home" saved={SAVED[landed]} plusOpen={open} />
      <AnimatePresence>{open && <AddPopover key="add" text={typed("linear.app", t, 2.2)} whole={t >= 4.0} ten={t >= 4.6} caret={t >= 2.1} />}</AnimatePresence>
      <AnimatePresence>{t >= 5.5 && t < 14.0 && <CrawlCard key="crawl" t={t} />}</AnimatePresence>
    </div>
  )
}

function Stack() {
  return (
    <span className="relative h-[38px] w-[52px] shrink-0">
      <span className="absolute top-0 left-3 h-7 w-10 rounded-[4px] ring-1 ring-black/10" style={shot("l-docs", 1.43)} />
      <span className="absolute top-[5px] left-1.5 h-7 w-10 rounded-[4px] ring-1 ring-black/10" style={shot("l-intake", 1.43)} />
      <span className="absolute top-2.5 left-0 h-7 w-10 rounded-[4px] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)]" style={shot("l-plan", 1.43)} />
    </span>
  )
}

function BoardsPopover({ t }: { t: number }) {
  const naming = t >= 2.4
  const name = typed("Pricing ideas", t, 2.65)
  return (
    <motion.div initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.12 } }} transition={{ duration: 0.15, ease }} className="absolute right-[136px] bottom-[88px] z-[55] flex w-[372px] origin-bottom flex-col gap-1 rounded-xl p-1.5 [background-color:var(--card)] shadow-[0_0_0_1px_rgb(33_32_28/0.08),0_1px_2px_0_rgb(33_32_28/0.12),0_4px_8px_-4px_rgb(33_32_28/0.16)]">
      <div className="flex h-14 items-center gap-3 rounded-md px-2 [background-color:var(--ink-3)]">
        <Stack />
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="truncate [color:var(--ink-12)]">All saves</span>
          <span className="truncate text-[12px] tabular-nums [color:var(--ink-10)]">123 items</span>
        </span>
        <span className="size-4 shrink-0 [color:var(--ink-12)]">
          <Icon d={IC.check} />
        </span>
      </div>
      <p className="px-2.5 py-2 text-[12px] leading-4 [color:var(--ink-10)]">No boards yet. Make one for a project or a mood, then add saves to it.</p>
      <div className="mx-1 h-px [background-color:var(--line)]" />
      {naming ? (
        <div className="flex h-10 items-center gap-2 px-1">
          <span className="flex h-8 min-w-0 flex-1 items-center rounded-md px-2.5 [background-color:var(--ink-4)]">
            {name ? <span className="[color:var(--ink-12)]">{name}</span> : null}
            <motion.span animate={{ opacity: [1, 1, 0, 0] }} transition={{ duration: 1, repeat: Infinity, times: [0, 0.5, 0.5, 1] }} className="ml-px h-4 w-px [background-color:var(--ink-12)]" />
            {!name && <span className="[color:var(--ink-10)]">e.g. Pricing pages</span>}
          </span>
          <span data-cursor="create" data-on={!!name} className="grid h-8 place-items-center rounded-md px-3 tracking-[-0.01em] [background-color:var(--ink-12)] [color:var(--ink-1)] opacity-60 shadow-[0_0_0_1px_var(--card)] data-[on=true]:opacity-100">Create</span>
        </div>
      ) : (
        <div data-cursor="newboard" className="flex h-10 items-center gap-2 rounded-md px-2.5 transition-colors duration-150 hover:[background-color:var(--ink-3)]">
          <span className="size-4 shrink-0 [color:var(--ink-11)]">
            <Icon d={IC.plus} />
          </span>
          <span className="[color:var(--ink-12)]">New board</span>
        </div>
      )}
    </motion.div>
  )
}

function SelFrame({ solo }: { solo: boolean }) {
  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} data-solo={solo} className="pointer-events-none absolute -inset-[5px] rounded-[4px] border-[1.5px] [border-color:color-mix(in_srgb,var(--board-select)_45%,transparent)] data-[solo=true]:[border-color:var(--board-select)]">
      {solo && (
        <>
          <span className="absolute -top-1 -left-1 size-2 rounded-[2px] border-[1.5px] [border-color:var(--board-select)] [background-color:var(--card)]" />
          <span className="absolute -top-1 -right-1 size-2 rounded-[2px] border-[1.5px] [border-color:var(--board-select)] [background-color:var(--card)]" />
          <span className="absolute -bottom-1 -left-1 size-2 rounded-[2px] border-[1.5px] [border-color:var(--board-select)] [background-color:var(--card)]" />
          <span className="absolute -right-1 -bottom-1 size-2 rounded-[2px] border-[1.5px] [border-color:var(--board-select)] [background-color:var(--card)]" />
          <span className="absolute -top-[21px] left-1/2 h-[19px] w-[1.5px] -translate-x-1/2 [background-color:var(--board-select)]" />
          <span className="absolute -top-[34px] left-1/2 size-3 -translate-x-1/2 rounded-full border-[1.5px] [border-color:var(--board-select)] [background-color:var(--card)]" />
        </>
      )}
    </motion.div>
  )
}

function BoardView({ t }: { t: number }) {
  const shown = boardTiles.filter((_, i) => t >= 4.35 + i * 0.14).length
  const sel = t >= 8.25 ? [] : t >= 6.65 ? ["b0", "b3"] : t >= 5.75 ? ["b0"] : []
  const grouped = t >= 7.45
  const renaming = t >= 7.45 && t < 8.25
  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.3 }} className="absolute inset-0">
      <div className="absolute inset-0 overflow-hidden">
        <AnimatePresence>
          {grouped && (
            <motion.div key="group" initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.3, ease }} className="absolute top-[195px] left-[256px] h-[374px] w-[256px] rounded-lg [background-color:var(--ink-3)] shadow-[0_0_0_1px_rgb(33_32_28/0.08)]">
              <div className="flex h-12 items-center gap-2 px-4">
                {renaming ? (
                  <span className="flex h-7 min-w-0 flex-1 items-center rounded-md px-2 [background-color:var(--ink-4)]">
                    <span className="rounded-[2px] px-px [background-color:color-mix(in_srgb,var(--board-select)_28%,transparent)]">Group 1</span>
                  </span>
                ) : (
                  <>
                    <span className="truncate [color:var(--ink-12)]">Group 1</span>
                    <span className="text-[12px] [color:var(--ink-10)]">2 pages</span>
                    <span className="ml-auto grid size-7 place-items-center rounded-full [color:var(--ink-10)] hover:[background-color:var(--ink-4)]">
                      <span className="size-4">
                        <Icon d={IC.more} />
                      </span>
                    </span>
                  </>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        {boardTiles.slice(0, shown).map((tile) => (
          <motion.div key={tile.id} data-cursor={"tile-" + tile.id} initial={{ opacity: 0, y: 10, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ duration: 0.4, ease }} className="group absolute h-[145px] w-[232px] rounded-md" style={{ left: tile.x, top: tile.y }}>
            <div className="relative size-full overflow-hidden rounded-md [background-color:var(--ink-3)] shadow-[0_0_0_1px_rgb(33_32_28/0.07),0_1px_2px_0_rgb(33_32_28/0.12),0_3px_4px_-2px_rgb(33_32_28/0.08)]">
              <div className="size-full" style={shot(tile.img, 1.6)} />
              <div className="pointer-events-none absolute inset-0 bg-black/0 transition-colors duration-150 group-hover:bg-black/[0.03]" />
            </div>
            <AnimatePresence>{sel.includes(tile.id) && <SelFrame key="sel" solo={sel.length === 1} />}</AnimatePresence>
          </motion.div>
        ))}
        <AnimatePresence>
          {sel.length > 1 && !renaming && (
            <motion.div key="bar" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.12 } }} transition={{ duration: 0.18, ease }} className="absolute top-[189px] left-[384px] z-40 flex h-10 -translate-x-1/2 items-center gap-0.5 rounded-full py-1 pr-1 pl-3.5 [background-color:var(--ink-12)] shadow-[0_0_0_1px_rgb(33_32_28/0.08),0_1px_2px_0_rgb(33_32_28/0.12),0_4px_8px_-4px_rgb(33_32_28/0.16)]">
              <span className="pr-2 whitespace-nowrap tabular-nums [color:color-mix(in_srgb,var(--ink-1)_60%,transparent)]">2 selected</span>
              {[["grid", "Group"], ["layers", "Make board"], ["folderAdd", "Add to board"]].map(([icon, label]) => (
                <span key={label} className="flex h-8 items-center gap-1.5 rounded-full px-3 whitespace-nowrap [color:var(--ink-1)] hover:bg-white/10">
                  <span className="size-3.5">
                    <Icon d={IC[icon]} />
                  </span>
                  {label}
                </span>
              ))}
              <span className="mx-1 h-4 w-px bg-white/20" />
              <span className="grid size-8 place-items-center rounded-full [color:color-mix(in_srgb,var(--ink-1)_70%,transparent)] hover:bg-white/10">
                <span className="size-3.5">
                  <Icon d={IC.trash} />
                </span>
              </span>
            </motion.div>
          )}
        </AnimatePresence>
        <AnimatePresence>
          {t >= 7.25 && t < 7.95 && (
            <motion.div key="g" initial={{ opacity: 0, y: 4, scale: 0.9 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.18 }} className="absolute top-[505px] left-[402px] z-[65] grid size-9 place-items-center rounded-lg border-b-[3px] text-[15px] [border-color:var(--ink-6)] [background-color:var(--card)] [color:var(--ink-12)] shadow-[0_0_0_1px_rgb(33_32_28/0.12),0_6px_14px_-4px_rgb(33_32_28/0.25)]">
              G
            </motion.div>
          )}
        </AnimatePresence>
        <Fades board />
      </div>
      <div className="absolute top-16 left-6 z-50 flex h-10 items-center gap-2 rounded-full py-1 pr-1 pl-1.5 [background-color:color-mix(in_oklab,var(--control)_90%,transparent)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] backdrop-blur-md">
        <span className="flex h-8 items-center rounded-full px-2.5 [color:var(--ink-12)] hover:[background-color:var(--ink-3)]">Pricing ideas</span>
        <span className="text-[12px] whitespace-nowrap tabular-nums [color:var(--ink-10)]">{shown ? shown + (shown === 1 ? " page" : " pages") : "Empty"}</span>
        <span className="mx-0.5 h-4 w-px [background-color:var(--ink-5)]" />
        <span className="grid size-8 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)]">
          <span className="size-4">
            <Icon d={IC.note} />
          </span>
        </span>
        <span className="grid size-8 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)]">
          <span className="size-4">
            <Icon d={IC.globe} />
          </span>
        </span>
        <span className="grid size-8 place-items-center rounded-full [color:var(--ink-11)] transition-colors duration-150 hover:[background-color:var(--ink-3)]">
          <span className="size-4">
            <Icon d={IC.more} />
          </span>
        </span>
      </div>
      <BottomBar mode="board" />
    </motion.div>
  )
}

function BoardScene({ t }: { t: number }) {
  const onBoard = t >= 4.0
  return (
    <div className="absolute inset-0">
      <AnimatePresence initial={false}>
        {onBoard ? (
          <BoardView key="board" t={t} />
        ) : (
          <motion.div key="home" exit={{ opacity: 0 }} transition={{ duration: 0.3 }} className="absolute inset-0">
            <HomeCanvas landed={10} />
            <BottomBar mode="home" saved={123} boardsOpen={t >= 1.05} />
            <AnimatePresence>{t >= 1.05 && <BoardsPopover key="boards" t={t} />}</AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
      <Lights />
      <HomeBar />
    </div>
  )
}

function Toast({ text }: { text: string }) {
  return (
    <motion.div initial={{ opacity: 0, y: 40 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 20 }} transition={{ duration: 0.4, ease }} className="pointer-events-none absolute inset-x-0 bottom-[84px] z-[80] flex justify-center">
      <div className="flex h-10 items-center gap-2.5 rounded-full p-1 [background-color:var(--card)] shadow-[0_0_0_1px_rgb(33_32_28/0.08),0_1px_2px_0_rgb(33_32_28/0.12),0_4px_8px_-4px_rgb(33_32_28/0.16)]">
      <span className="grid size-8 place-items-center rounded-full [background-color:var(--green-3)] [color:var(--green-11)] shadow-[0_1px_2px_0_rgb(33_131_88/0.16),0_0_0_1px_rgb(33_131_88/0.14)]">
        <span className="size-4">
          <Icon d={IC.check} />
        </span>
      </span>
      <span className="pr-3 whitespace-nowrap">{text}</span>
      </div>
    </motion.div>
  )
}

function Inspector({ t }: { t: number }) {
  const tokens = t >= 2.55
  const hover = !tokens && t >= 1.5 && t < 2.2
  const hot = t >= 4.7 ? "#62666d" : t >= 4.1 ? "#8a8f98" : t >= 3.4 ? "#f7f8f8" : ""
  return (
    <>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.2 }} className="absolute inset-0 z-[60] [background-color:var(--backdrop)] backdrop-blur-[2px]">
        <div className="absolute inset-x-0 top-0 h-16 [background-color:var(--card)]" />
      </motion.div>
      <motion.div initial={{ opacity: 0, y: 16, filter: "blur(4px)" }} animate={{ opacity: 1, y: 0, filter: "blur(0px)" }} transition={{ duration: 0.24, ease }} className="absolute top-16 left-6 z-[61] flex h-[712px] w-[1232px] overflow-hidden rounded-xl [background-color:var(--card)] shadow-[0_0_0_1px_rgb(33_32_28/0.07),0_1px_2px_0_rgb(33_32_28/0.14),0_6px_8px_-4px_rgb(33_32_28/0.14)]">
        <section className="flex min-w-0 flex-1 flex-col gap-4 p-5 [background-color:var(--ink-3)]">
          <div className="flex min-h-8 items-center gap-2">
            <div className="flex items-center rounded-full p-0.5 [background-color:var(--ink-3)]">
              <span className="relative flex h-7 items-center gap-1.5 rounded-full px-3 [background-color:var(--control)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)]">
                <span className="size-3.5">
                  <Icon d={IC.monitor} />
                </span>
                Desktop
              </span>
              <span className="flex h-7 items-center gap-1.5 rounded-full px-3 [color:var(--ink-11)] hover:[color:var(--ink-12)]">
                <span className="size-3.5">
                  <Icon d={IC.phone} />
                </span>
                Mobile
              </span>
            </div>
            <div className="flex items-center rounded-full p-0.5 [background-color:var(--ink-3)]">
              <span className="flex h-7 items-center rounded-full px-3 [background-color:var(--control)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)]">Static</span>
              <span className="flex h-7 items-center rounded-full px-3 [color:var(--ink-11)] hover:[color:var(--ink-12)]">Live</span>
            </div>
            <span className="flex-1" />
            <div className="flex items-center gap-1">
              <span className="grid size-8 place-items-center rounded-full [background-color:var(--control)] [color:var(--ink-11)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)]">
                <span className="size-4">
                  <Icon d={IC.left} />
                </span>
              </span>
              <span className="px-1.5 text-[12px] tabular-nums [color:var(--ink-10)]">96 of 123</span>
              <span className="grid size-8 place-items-center rounded-full [background-color:var(--control)] [color:var(--ink-11)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)]">
                <span className="size-4">
                  <Icon d={IC.right} />
                </span>
              </span>
            </div>
          </div>
          <div className="relative min-h-0 flex-1 overflow-hidden rounded-xl [background-color:var(--surface-top)] shadow-[0_0_0_1px_rgb(33_32_28/0.07),0_1px_2px_0_rgb(33_32_28/0.12),0_3px_4px_-2px_rgb(33_32_28/0.08)]">
            <img src={PREVIEW} alt="linear.app home page" draggable={false} className="block w-full" />
            <AnimatePresence>
              {hover && (
                <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }} className="pointer-events-none absolute inset-x-0 top-0 h-[782px] outline-[1.5px] -outline-offset-2 outline-[color-mix(in_srgb,var(--note)_70%,transparent)] [outline-style:solid]">
                  <span className="absolute top-0 left-0 flex h-6 items-center rounded-br-md px-2 text-[12px] whitespace-nowrap [background-color:var(--note)] [color:var(--note-ink)]">The product development system for teams and agents</span>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </section>
        <aside className="flex w-[392px] shrink-0 flex-col border-l [border-color:var(--line)]">
          <div className="flex shrink-0 flex-col gap-3 px-5 pt-5 pb-4">
            <div className="flex min-h-8 items-center gap-2 pr-20">
              <span className="flex h-7 min-w-0 items-center gap-1.5 rounded-full pr-2 pl-1.5 [background-color:var(--control)] [color:var(--ink-11)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] transition-colors duration-150 hover:[color:var(--ink-12)]">
                <Fav site="linear" />
                linear.app
                <span className="[color:var(--ink-10)]">· 10 pages</span>
                <span className="size-3.5 [color:var(--ink-10)]">
                  <Icon d={IC.right} />
                </span>
              </span>
            </div>
            <div className="grid gap-1">
              <h2 className="text-xl leading-7 font-medium tracking-[-0.025em] text-balance [color:var(--ink-12)]">Linear – The system for product development</h2>
              <p className="truncate [color:var(--ink-10)]">linear.app · saved Nov 30</p>
            </div>
            <div className="flex items-center gap-2 pt-1">
              <span className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-md px-3 tracking-[-0.01em] [background-color:var(--ink-12)] [color:var(--ink-1)] shadow-[0_0_0_1px_var(--ink-1)] transition-colors duration-150 hover:[background-color:color-mix(in_oklab,var(--ink-12)_90%,var(--ink-1))]">
                <span className="size-4">
                  <Icon d={IC.folderAdd} />
                </span>
                Add to board
              </span>
              <span className="flex h-9 items-center gap-1.5 rounded-md px-3.5 [background-color:var(--control)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] transition-colors duration-150 hover:[background-color:var(--ink-2)]">
                Visit
                <span className="size-3.5 [color:var(--ink-10)]">
                  <Icon d={IC.upRight} />
                </span>
              </span>
              <span className="grid size-9 place-items-center rounded-md [background-color:var(--control)] [color:var(--ink-11)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)]">
                <span className="size-4">
                  <Icon d={IC.more} />
                </span>
              </span>
            </div>
            <div className="flex">
              <span className="flex h-6 items-center rounded-full px-2.5 text-[12px] [background-color:var(--ink-3)] [color:var(--ink-11)] hover:[background-color:var(--ink-4)]">Pricing ideas</span>
            </div>
          </div>
          <div className="flex h-10 shrink-0 items-center gap-1.5 border-b px-3 [border-color:var(--line)]">
            {["Sections", "Tokens", "Motion"].map((tab) => (
              <span key={tab} data-cursor={"tab-" + tab} data-on={tokens ? tab === "Tokens" : tab === "Sections"} className="flex h-10 items-center px-[7px] [color:var(--ink-11)] transition-colors duration-150 hover:[color:var(--ink-12)] data-[on=true]:[color:var(--ink-12)]">
                {tab}
              </span>
            ))}
          </div>
          <div className="relative min-h-0 flex-1 overflow-hidden">
            <AnimatePresence initial={false} mode="wait">
              {tokens ? (
                <motion.div key="tokens" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }} className="grid gap-8 p-5">
                  <section>
                    <h3 className="mb-3 text-sm font-medium">Colors</h3>
                    <div className="grid grid-cols-5 gap-2">
                      {swatches.map((c) => (
                        <div key={c} data-cursor={"sw-" + c} data-copy={c} data-hot={hot === c} className="group min-w-0 self-start">
                          <div className="aspect-square rounded-md shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] transition-[scale] duration-150 group-active:scale-[0.97]" style={{ background: c }} />
                          <div data-hot={hot === c} className="mt-1 font-mono text-[10px] leading-3 [color:var(--ink-10)] group-hover:[color:var(--ink-12)] data-[hot=true]:[color:var(--ink-12)]">{c}</div>
                        </div>
                      ))}
                    </div>
                  </section>
                  <section>
                    <h3 className="mb-3 text-sm font-medium">Typography</h3>
                    <div className="space-y-3">
                      <div>
                        <div className="truncate text-lg [font-family:var(--font-sans)]">Inter Variable</div>
                        <div className="truncate font-mono text-[10px] [color:var(--ink-10)]">"Inter Variable", "SF Pro Display", -apple-system, "system-ui"</div>
                      </div>
                      <div>
                        <div className="truncate font-mono text-lg">Berkeley Mono</div>
                        <div className="truncate font-mono text-[10px] [color:var(--ink-10)]">"Berkeley Mono", ui-monospace, "SF Mono", Menlo, monospace</div>
                      </div>
                    </div>
                  </section>
                </motion.div>
              ) : (
                <motion.div key="sections" exit={{ opacity: 0 }} transition={{ duration: 0.12 }} className="flex flex-col gap-1 p-3">
                  {sectionRows.map((row, i) => (
                    <div key={row.label} data-cursor={"section-" + i} data-on={i === 0 && hover} className="flex h-16 items-center gap-3 rounded-md px-2 transition-colors duration-150 hover:[background-color:var(--ink-3)] data-[on=true]:[background-color:var(--ink-3)]">
                      <span className="h-11 w-[72px] shrink-0 rounded-[4px] outline-1 -outline-offset-1 outline-black/10 [background-color:var(--ink-4)]" style={shot(row.img)} />
                      <span className="grid min-w-0">
                        <span className="truncate [color:var(--ink-12)]">{row.label}</span>
                        <span className="text-[12px] tabular-nums [color:var(--ink-10)]">{row.size}</span>
                      </span>
                    </div>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
          <div className="flex shrink-0 flex-col gap-2 border-t p-5 [border-color:var(--line)]">
            <span className="text-[12px] [color:var(--ink-10)]">Why you saved this</span>
            <div className="min-h-16 rounded-md p-3 leading-snug [background-color:var(--ink-3)] [color:var(--ink-10)]">What to borrow from it</div>
          </div>
        </aside>
        <div className="absolute top-5 right-5 z-20 flex items-center gap-2">
          <span className="grid size-8 place-items-center rounded-full [background-color:var(--control)] [color:var(--ink-11)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] hover:[background-color:var(--ink-2)]">
            <span className="size-4">
              <Icon d={IC.full} />
            </span>
          </span>
          <span className="grid size-8 place-items-center rounded-full [background-color:var(--control)] [color:var(--ink-11)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] hover:[background-color:var(--ink-2)]">
            <span className="size-4">
              <Icon d={IC.x} />
            </span>
          </span>
        </div>
      </motion.div>
    </>
  )
}

function StylesScene({ t, copied }: { t: number; copied: string }) {
  const toast = copied || (t >= 5.05 && t < 8.6 ? "Copied #62666d" : "")
  return (
    <div className="absolute inset-0">
      <HomeCanvas landed={10} />
      <BottomBar mode="home" saved={123} />
      <Lights />
      <HomeBar />
      {t >= 0.9 && <Inspector t={t} />}
      <AnimatePresence>{toast && <Toast key={toast} text={toast} />}</AnimatePresence>
    </div>
  )
}

function AgentScene({ t }: { t: number }) {
  return (
    <div className="absolute inset-0">
      <div className="absolute inset-0 overflow-hidden">
        {scopeTiles.map((tile) => (
          <div key={tile.id} data-cursor={tile.target || undefined} className="group absolute w-[240px] overflow-hidden rounded-md [background-color:var(--ink-3)] shadow-[0_0_0_1px_rgb(33_32_28/0.07),0_1px_2px_0_rgb(33_32_28/0.12),0_3px_4px_-2px_rgb(33_32_28/0.08)]" style={{ left: tile.x, top: tile.y, height: tileH(tile.img, true) }}>
            <div data-fade={SHEET.r[tile.img][3] >= 600} className="size-full data-[fade=true]:[mask-image:linear-gradient(to_bottom,#000_78%,transparent)]" style={shot(tile.img)} />
            <div className="pointer-events-none absolute inset-0 bg-black/0 transition-colors duration-150 group-hover:bg-black/[0.03]" />
            <div className="absolute inset-x-2 bottom-2 flex translate-y-1 opacity-0 transition-[opacity,translate] duration-200 group-hover:translate-y-0 group-hover:opacity-100">
              <span className="flex h-7 max-w-full items-center rounded-full px-2.5 text-[12px] [background-color:var(--control)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)]">
                <span className="truncate">{tile.path}</span>
              </span>
            </div>
          </div>
        ))}
        <Fades />
      </div>
      <Lights />
      <ScopeBar />
      <BottomBar mode="scope" />
    </div>
  )
}

function SnipApp({ ch, t, copied, ptr }: { ch: string; t: number; copied: string; ptr: { x: number; y: number } | null }) {
  if (ch === "capture") return <CaptureScene t={t} />
  if (ch === "lens") return <LensScene t={t} ptr={ptr} />
  if (ch === "board") return <BoardScene t={t} />
  if (ch === "styles") return <StylesScene t={t} copied={copied} />
  return <AgentScene t={t} />
}

function Glow({ ch, t, root }: { ch: string; t: number; root: React.RefObject<HTMLDivElement | null> }) {
  const row = ch === "agent" ? [...cliRows].reverse().find((r) => t >= r.at && t < r.at + 1.6 && r.target) : undefined
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const key = row ? row.target : ""
  useIsoLayoutEffect(() => {
    const el = key ? root.current?.querySelector(`[data-cursor="${key}"]`) : null
    const r = root.current?.getBoundingClientRect()
    if (!el || !r) return setBox(null)
    const b = el.getBoundingClientRect()
    const k = r.width / APP_W
    setBox({ x: (b.left - r.left) / k, y: (b.top - r.top) / k, w: b.width / k, h: b.height / k })
  }, [key, root])
  return (
    <AnimatePresence>
      {row && box && (
        <motion.div key={key} initial={{ opacity: 0, scale: 1.04 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.3, ease }} className="pointer-events-none absolute z-[65] rounded-[10px] border-2 [border-color:var(--cli-claude)] shadow-[0_0_0_5px_color-mix(in_srgb,var(--cli-claude)_22%,transparent)]" style={{ left: box.x - 6, top: box.y - 6, width: box.w + 12, height: box.h + 12 }}>
          <span data-below={box.y < 80} className="absolute -top-8 left-0 flex h-6 items-center gap-1.5 rounded-md px-2 [font-family:var(--play-mono)] text-[12px] whitespace-nowrap [background-color:var(--cli-claude)] [color:var(--card)] data-[below=true]:top-[calc(100%_+_8px)]">
            Claude Code · {row.name.replace("snip - ", "")}
          </span>
        </motion.div>
      )}
    </AnimatePresence>
  )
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

function pickTile(g: Geo, wx: number, wy: number, zoom: number, current: number) {
  const half = Math.min(28 / zoom, 120) / 2
  const x0 = wx - half, x1 = wx + half, y0 = wy - half, y1 = wy + half
  let best = -1, bestArea = 0, currentArea = 0
  for (let i = 0; i < g.x.length; i++) {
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

function lensTargets(g: Geo, cluster: number[], centres: { x: number; y: number }[], target: number, centre: number, rw: number, zoom: number, width: number, height: number, shown?: number) {
  const n = g.x.length
  const out = new Float64Array(n * 3)
  for (let i = 0; i < n; i++) out[i * 3 + 2] = 1
  if (target < 0) return out
  const cx = g.x[target], cy = g.y[target], own = cluster[target]
  const tw = g.w[target] * zoom, th = g.h[target] * zoom
  const bound = 0.45 * Math.min(width, height)
  const area = new Float64Array(LENS_TABLE + 1)
  const grow = (magnify: number) => {
    for (let j = 1; j <= LENS_TABLE; j++) {
      const s0 = 1 + (magnify - 1) * FALLOFF[j - 1], s1 = 1 + (magnify - 1) * FALLOFF[j]
      area[j] = area[j - 1] + (((j - 1) / LENS_TABLE) * (s0 * s0 - 1) + (j / LENS_TABLE) * (s1 * s1 - 1)) / LENS_TABLE
    }
  }
  const moat = 0.06 * rw
  const shift = (u: number) => rw * (Math.sqrt(u * u + sampleTable(area, u)) - u) + moat * Math.min(1, u / 0.35)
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
      const s = u < 1 ? 1 + (magnify - 1) * sampleTable(FALLOFF, u) : 1, d = r > 1e-6 ? shift(u) / r : 0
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
    out[i * 3 + 2] = u < 1 ? 1 + (magnify - 1) * sampleTable(FALLOFF, u) : 1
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

const farGeo: Geo = { x: Float64Array.from(FAR.tiles, (t) => t[1] as number), y: Float64Array.from(FAR.tiles, (t) => t[2] as number), w: Float64Array.from(FAR.tiles, () => 240), h: Float64Array.from(FAR.tiles, (t) => t[3] as number) }
const farCluster = FAR.tiles.map((t) => t[4] as number)
const farCentres = FAR.discs.map(([x, y]) => ({ x, y }))
const DISC_SITE = ["linear", "mistral", "vercel"]
const DISC_TITLE = ["Linear", "Mistral", "Vercel"]
const OVERVIEW = { x: FAR.overview[0], y: FAR.overview[1], z: FAR.overview[2], disc: -1 }
const framing = (k: number) => ({ x: FAR.discs[k][0], y: FAR.discs[k][1], z: Math.min(0.5, Math.max(0.4, (800 * 0.84) / (2 * FAR.discs[k][2]))), disc: k })
const discTops = FAR.discs.map((_, k) => {
  let best = -1
  FAR.tiles.forEach((t, i) => {
    if (t[4] === k && (best < 0 || (t[2] as number) - (t[3] as number) / 2 < (FAR.tiles[best][2] as number) - (FAR.tiles[best][3] as number) / 2)) best = i
  })
  return { x: FAR.tiles[best][1] as number, y: (FAR.tiles[best][2] as number) - (FAR.tiles[best][3] as number) / 2 }
})
const FRAME_AT = 5.3
const OV_PATH = [[600, 380], [690, 262], [805, 330], [915, 238], [1040, 322], [1112, 448], [985, 560], [845, 498], [722, 560]]
const FR_PATH = [[520, 330], [650, 250], [790, 335], [868, 470], [728, 560], [565, 500], [470, 395], [600, 318]]
const clickTile = (() => {
  let best = 0
  FAR.tiles.forEach((t, i) => {
    const d = Math.hypot((t[1] as number) - FAR.discs[0][0], (t[2] as number) - FAR.discs[0][1])
    const b = Math.hypot((FAR.tiles[best][1] as number) - FAR.discs[0][0], (FAR.tiles[best][2] as number) - FAR.discs[0][1])
    if (String(t[0]).startsWith("l-") && (!String(FAR.tiles[best][0]).startsWith("l-") || d < b)) best = i
  })
  return best
})()
const CLICK_AT = [((FAR.tiles[clickTile][1] as number) - OVERVIEW.x) * OVERVIEW.z + 640, ((FAR.tiles[clickTile][2] as number) - OVERVIEW.y) * OVERVIEW.z + 400]

function along(pts: number[][], t0: number, t1: number, t: number) {
  const n = pts.length - 1
  const u = Math.min(n, Math.max(0, ((t - t0) / (t1 - t0)) * n))
  const i = Math.min(n - 1, Math.floor(u)), f = u - i
  const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(n, i + 2)]
  const cr = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (c - a) * f + (2 * a - 5 * b + 4 * c - d) * f * f + (3 * b - a - 3 * c + d) * f * f * f)
  return { x: cr(p0[0], p1[0], p2[0], p3[0]), y: cr(p0[1], p1[1], p2[1], p3[1]) }
}

function lensCursor(t: number) {
  if (t < 0.6) return { x: OV_PATH[0][0], y: OV_PATH[0][1] }
  if (t < 4.6) return along(OV_PATH, 0.6, 4.6, t)
  if (t < 5.1) {
    const e = OV_PATH[OV_PATH.length - 1], f = (t - 4.6) / 0.5, s = f * f * (3 - 2 * f)
    return { x: e[0] + (CLICK_AT[0] - e[0]) * s, y: e[1] + (CLICK_AT[1] - e[1]) * s }
  }
  if (t < 6.0) return { x: CLICK_AT[0], y: CLICK_AT[1] }
  return along([CLICK_AT, ...FR_PATH], 6.0, 10.5, t)
}

function LensScene({ t, ptr }: { t: number; ptr: { x: number; y: number } | null }) {
  const [userView, setUserView] = useState<typeof OVERVIEW | null>(null)
  const current = useRef(-1)
  useEffect(() => {
    if (!ptr) setUserView(null)
  }, [ptr])
  const view = userView ?? (t < FRAME_AT ? OVERVIEW : framing(0))
  const moving = !ptr && t >= FRAME_AT - 0.05 && t < FRAME_AT + 0.65
  const p = ptr ?? lensCursor(t)
  const wx = (p.x - 640) / view.z + view.x, wy = (p.y - 400) / view.z + view.y
  let target = -1
  if (!moving) {
    const picked = pickTile(farGeo, wx, wy, view.z, current.current)
    target = picked >= 0 && (view.disc < 0 || farCluster[picked] === view.disc) ? picked : -1
  }
  current.current = target
  const lens = useMemo(() => (view.disc >= 0 ? lensTargets(farGeo, farCluster, farCentres, target, 400, 768, view.z, 1280, 800, 0.1) : lensTargets(farGeo, farCluster, farCentres, target, 280, 512, view.z, 1280, 800)), [target, view.disc, view.z])
  const onClick = () => {
    if (!ptr) return
    const hit = pickTile(farGeo, wx, wy, view.z, -1)
    if (hit < 0) setUserView(OVERVIEW)
    else if (farCluster[hit] !== view.disc) setUserView(framing(farCluster[hit]))
  }
  return (
    <div className="absolute inset-0">
      <div onClick={onClick} className="absolute inset-0 overflow-hidden">
        <motion.div initial={false} animate={{ x: 640 - view.x * view.z, y: 400 - view.y * view.z, scale: view.z }} transition={{ type: "spring", bounce: 0, duration: 0.56 }} className="absolute top-0 left-0 origin-top-left">
          {FAR.tiles.map((tile, i) => (
            <motion.div
              key={i}
              data-fade={tile[3] === 300}
              initial={false}
              animate={{ x: lens[i * 3], y: lens[i * 3 + 1], scale: lens[i * 3 + 2], opacity: view.disc >= 0 && tile[4] !== view.disc ? 0.12 : 1 }}
              transition={{ type: "spring", bounce: 0, duration: 0.38 }}
              className="absolute overflow-hidden [background-color:var(--ink-3)] data-[fade=true]:[mask-image:linear-gradient(to_bottom,#000_78%,transparent)]"
              style={{ left: (tile[1] as number) - 120, top: (tile[2] as number) - (tile[3] as number) / 2, width: 240, height: tile[3] as number, zIndex: i === target ? 999 : Math.round(lens[i * 3 + 2] * 100), ...shot(tile[0] as string) }}
            />
          ))}
        </motion.div>
        <AnimatePresence>
          {view.z < 0.3 &&
            discTops.map((top, k) => (
              <motion.div key={"label" + k} initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { delay: 0.35, duration: 0.2 } }} exit={{ opacity: 0, transition: { duration: 0.12 } }} className="absolute z-[900] flex h-7 -translate-x-1/2 items-center gap-1.5 rounded-full px-2 [background-color:var(--control)] shadow-[0_1px_2px_0_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] hover:[background-color:var(--ink-2)]" style={{ left: (top.x - view.x) * view.z + 640, top: (top.y - view.y) * view.z + 400 - 33 }}>
                <span className="block size-3.5 shrink-0 rounded-[4px]" style={shot("fav-" + DISC_SITE[k])} />
                {DISC_TITLE[k]}
              </motion.div>
            ))}
        </AnimatePresence>
        <Fades />
      </div>
      <Lights />
      <HomeBar />
      <BottomBar mode="home" saved={123} zoom={Math.round(view.z * 100) + "%"} />
    </div>
  )
}

function ChapterBox() {
  return (
    <motion.div layoutId="chapter-box" transition={{ duration: 0.5, ease }} className="size-full inset-0 block absolute z-[-10]">
      <div className="size-full flex absolute flex-col left-0 top-0">
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--mascot-contour-soft)] mx-4 my-0"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--mascot-contour-soft)] mx-2 my-0"></div>
        <div className="block h-2 shrink-0 self-stretch [background-color:var(--mascot-contour-soft)] mx-1 my-0"></div>
        <div className="block min-h-0 self-stretch [background-color:var(--mascot-contour-soft)] flex-1"></div>
        <div className="block h-2 shrink-0 self-stretch [background-color:var(--mascot-contour-soft)] mx-1 my-0"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--mascot-contour-soft)] mx-2 my-0"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--mascot-contour-soft)] mx-4 my-0"></div>
      </div>
      <div className="size-[calc(100%_-_8px)] flex absolute flex-col left-1 top-1">
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--card)] mx-3 my-0"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--card)] mx-2 my-0"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--card)] mx-1 my-0"></div>
        <div className="block min-h-0 self-stretch [background-color:var(--card)] flex-1"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--card)] mx-1 my-0"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--card)] mx-2 my-0"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--card)] mx-3 my-0"></div>
      </div>
      <div className="size-[calc(100%_-_8px)] flex absolute flex-col left-1 top-1 opacity-20">
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--mascot-contour)] mx-3 my-0"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--mascot-contour)] mx-2 my-0"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--mascot-contour)] mx-1 my-0"></div>
        <div className="block min-h-0 self-stretch [background-color:var(--mascot-contour)] flex-1"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--mascot-contour)] mx-1 my-0"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--mascot-contour)] mx-2 my-0"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--mascot-contour)] mx-3 my-0"></div>
      </div>
      <div className="flex absolute w-[calc(100%_-_12px)] h-[calc(100%_-_16px)] flex-col left-1 top-1">
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--dev-paper)] mx-3 my-0"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--dev-paper)] mx-2 my-0"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--dev-paper)] mx-1 my-0"></div>
        <div className="block min-h-0 self-stretch [background-color:var(--dev-paper)] flex-1"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--dev-paper)] mx-1 my-0"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--dev-paper)] mx-2 my-0"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--dev-paper)] mx-3 my-0"></div>
      </div>
      <div className="flex absolute w-[calc(100%_-_16px)] h-[calc(100%_-_20px)] flex-col left-2 top-2">
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--card)] mx-2 my-0"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--card)] mx-1 my-0"></div>
        <div className="block min-h-0 self-stretch [background-color:var(--card)] flex-1"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--card)] mx-1 my-0"></div>
        <div className="block h-1 shrink-0 self-stretch [background-color:var(--card)] mx-2 my-0"></div>
      </div>
    </motion.div>
  )
}

/**
 * The static stand-in for the demo: same boxes and aspect ratio as
 * WatchSnipWork, but no state, effects or timers. Server-render it so the
 * section has real text and a reserved height, then swap in the live island.
 */
export function WatchPoster() {
  return (
    <div className="flex w-full flex-1 flex-col gap-6 lg:gap-8">
      <div className="flex w-full flex-1 min-h-0 flex-col gap-6 lg:flex-row">
        <div className="hidden w-[300px] shrink-0 flex-col justify-center gap-1 lg:flex">
          {chapters.map((c, i) => (
            <div key={c.id} className={"flex flex-col px-7 py-[18px]" + (i === 0 ? " gap-3 pt-6 pb-7" : " gap-1.5")}>
              <span className="[color:var(--dev-blue)] [font-family:var(--gallery-mono)] text-[13px] font-medium leading-none">{c.num}</span>
              <span className="[color:var(--play-display)] text-[22px] font-bold leading-[1.15] tracking-[-0.5px]">{c.title}</span>
              {i === 0 && <span className="[color:var(--play-ink-soft)] text-base leading-[1.55]">{c.desc}</span>}
            </div>
          ))}
        </div>
        <div
          className="relative block aspect-[1.1] flex-1 overflow-clip rounded-[20px] bg-cover bg-left bg-no-repeat [container-type:size] lg:aspect-auto lg:min-h-[480px] lg:rounded-[28px]"
          style={{ backgroundImage: 'url("/site/stage.webp")' }}
        >
          <picture>
            <source srcSet="/site/demo-preview.avif" type="image/avif" />
            <img
              src="/site/demo-preview.webp"
              alt="The Snip library window from the demo, with saved sites and their pages"
              width={1440}
              height={1250}
              loading="lazy"
              decoding="async"
              className="absolute left-3 top-3 aspect-[1.6] w-[calc(100cqw_-_24px)] rounded-[12px] object-cover object-top shadow-[0_0_0_1px_rgb(33_32_28/0.12),0_2px_4px_var(--dev-shadow),0_24px_60px_var(--dev-shadow)] lg:left-6 lg:top-6 lg:w-[min(89.4cqw,calc((100cqh_-_164px)*1.6))]"
            />
          </picture>
        </div>
      </div>
    </div>
  )
}

/** "Watch Snip work": a scripted, chaptered demo of the app. Hover pauses it; it also idles while off screen. */
export function WatchSnipWork() {
  const [clock, setClock] = useState({ ch: 0, t: 0 })
  const [paused, setPaused] = useState(false)
  const pausedRef = useRef(false)
  const offscreen = useRef(true)
  const rootRef = useRef<HTMLDivElement>(null)
  const last = useRef(0)
  const rows = useRef<(HTMLDivElement | null)[]>([])
  const tabs = useRef<(HTMLButtonElement | null)[]>([])
  const stageRef = useRef<HTMLDivElement>(null)
  const winRef = useRef<HTMLDivElement>(null)
  const appRef = useRef<HTMLDivElement>(null)
  const [copied, setCopied] = useState("")
  const [ptr, setPtr] = useState<{ x: number; y: number } | null>(null)
  const [stage, setStage] = useState({ w: 1052, h: 752, win: 940 })
  const active = clock.ch
  const id = chapters[active].id
  const t = clock.t

  const preloaded = useRef(false)
  const frame = useRef(0)
  const running = useRef(false)
  const acc = useRef(0)

  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const preload = () => {
      if (preloaded.current) return
      preloaded.current = true
      for (const src of [ATLAS, ATLAS2, PREVIEW]) new Image().src = src
    }
    const step = (now: number) => {
      const dt = Math.min(0.1, (now - last.current) / 1000)
      last.current = now
      if (pausedRef.current) acc.current = 0
      else acc.current += dt
      // Keep the demo at its authored 30 fps: commit at most once per frame
      // budget instead of re-rendering the whole window on every vsync.
      if (acc.current >= 1 / 30) {
        const delta = acc.current
        acc.current = 0
        setClock((c) => (c.t + delta >= chapters[c.ch].dur ? { ch: (c.ch + 1) % chapters.length, t: 0 } : { ch: c.ch, t: c.t + delta }))
      }
      frame.current = requestAnimationFrame(step)
    }
    const start = () => {
      if (running.current || pausedRef.current || document.hidden || offscreen.current) return
      running.current = true
      last.current = performance.now()
      frame.current = requestAnimationFrame(step)
    }
    const stop = () => {
      running.current = false
      if (frame.current) cancelAnimationFrame(frame.current)
      frame.current = 0
    }
    const io = new IntersectionObserver(([e]) => {
      offscreen.current = !e.isIntersecting
      if (e.isIntersecting) {
        preload()
        start()
      } else stop()
    })
    io.observe(el)
    const onVisibility = () => {
      if (document.hidden) stop()
      else if (!offscreen.current) start()
    }
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      io.disconnect()
      document.removeEventListener("visibilitychange", onVisibility)
      stop()
    }
  }, [])

  useIsoLayoutEffect(() => {
    const el = stageRef.current
    const win = winRef.current
    if (!el || !win) return
    const measure = () => setStage({ w: el.clientWidth, h: el.clientHeight, win: win.clientWidth })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    ro.observe(win)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const tab = tabs.current[active]
    const row = tab?.parentElement
    if (!tab || !row || offscreen.current || !row.offsetParent) return
    row.scrollTo({ left: tab.offsetLeft - row.offsetLeft - 4, behavior: "smooth" })
  }, [active])

  useEffect(() => {
    if (!copied) return
    const id = setTimeout(() => setCopied(""), 2600)
    return () => clearTimeout(id)
  }, [copied])

  const onAppClick = (e: React.MouseEvent) => {
    const value = (e.target as HTMLElement).closest("[data-copy]")?.getAttribute("data-copy")
    if (!value) return
    navigator.clipboard?.writeText(value).catch(() => {})
    setCopied("Copied " + value)
  }

  const hold = (on: boolean) => {
    pausedRef.current = on
    setPaused(on)
  }

  const seek = (i: number) => setClock({ ch: i, t: 0 })

  const onAccordionKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return
    e.preventDefault()
    const next = (active + (e.key === "ArrowDown" ? 1 : chapters.length - 1)) % chapters.length
    seek(next)
    rows.current[next]?.focus()
  }

  const fit = stage.win / APP_W
  const k = id === "styles" && copied ? cams.styles[2] : camAt(id, t)
  const zoom = fit * (APP_W / k.w)
  const winH = stage.win / 1.6
  const cliH = Math.min(480, stage.h - 228)
  const peekY = Math.max(0, winH + cliH + 64 - stage.h)

  return (
    <div ref={rootRef} className="flex w-full flex-1 flex-col [background-color:var(--dev-paper)] [font-family:var(--font-sans)] text-base font-normal not-italic leading-normal tracking-[0px] gap-6 lg:gap-8 [cursor:-webkit-image-set(url(/site/demo-extra.png)_1x,url(/site/cursor.png)_2x)_0_0,auto]">
      <MotionConfig reducedMotion="user">
        <div className="flex w-full flex-1 min-h-0 flex-col gap-6 lg:flex-row">
          <LayoutGroup>
            <div role="tablist" aria-orientation="vertical" onKeyDown={onAccordionKey} className="hidden w-[300px] flex-col shrink-0 justify-center gap-1 lg:flex">
              {chapters.map((c, i) => (
                <motion.div
                  key={c.id}
                  layout
                  ref={(el) => {
                    rows.current[i] = el
                  }}
                  transition={{ layout: { duration: 0.45, ease } }}
                  role="tab"
                  tabIndex={i === active ? 0 : -1}
                  aria-selected={i === active}
                  data-active={i === active}
                  onClick={() => seek(i)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault()
                      seek(i)
                    }
                  }}
                  className="group flex relative z-[1] flex-col px-7 py-[18px] [cursor:-webkit-image-set(url(/site/demo-extra.png)_1x,url(/site/cursor.png)_2x)_0_0,pointer] outline-none select-none data-[active=true]:pt-6 data-[active=true]:pb-7 focus-visible:[box-shadow:0_0_0_2px_var(--dev-blue)] rounded-[4px]"
                >
                  {i === active && <ChapterBox />}
                  {i === active ? (
                    <motion.div key="open" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, delay: 0.12, ease }} className="flex flex-col gap-3">
                      <div className="flex justify-between items-baseline">
                        <span className="w-fit [color:var(--dev-blue)] [font-family:var(--gallery-mono)] text-[13px] font-medium not-italic leading-none tracking-[0px] text-left [direction:ltr] break-normal [overflow-wrap:normal] block whitespace-normal">{c.num}</span>
                      </div>
                      <span className="[color:var(--dev-pencil)] [font-family:var(--play-display)] text-[28px] font-bold not-italic leading-[1.1] tracking-[-0.9px] text-left [direction:ltr] break-normal [overflow-wrap:normal] block whitespace-normal">{c.title}</span>
                      <span className="[color:var(--play-ink-soft)] [font-family:var(--font-sans)] text-base font-normal not-italic leading-[1.55] tracking-[0px] text-left [direction:ltr] break-normal [overflow-wrap:normal] block whitespace-normal">{c.desc}</span>
                    </motion.div>
                  ) : (
                    <motion.div key="closed" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.3, ease }} className="flex items-baseline gap-4">
                      <span className="w-fit [color:var(--ink-11)] [font-family:var(--gallery-mono)] text-[13px] font-medium not-italic leading-none tracking-[0px] text-left [direction:ltr] break-normal [overflow-wrap:normal] block whitespace-normal">{c.num}</span>
                      <span className="[color:var(--play-ink-soft)] [font-family:var(--play-display)] text-[22px] font-bold not-italic leading-[1.15] tracking-[-0.5px] text-left [direction:ltr] break-normal [overflow-wrap:normal] block whitespace-normal flex-1 transition-colors duration-200 group-hover:[color:var(--dev-pencil)]">{c.title}</span>
                    </motion.div>
                  )}
                </motion.div>
              ))}
            </div>
          </LayoutGroup>
          <div
            ref={stageRef}
            onPointerEnter={(e) => e.pointerType === "mouse" && hold(true)}
            onPointerLeave={(e) => e.pointerType === "mouse" && hold(false)}
            onPointerUp={(e) => e.pointerType !== "mouse" && hold(!pausedRef.current)}
            className="block relative aspect-[1.1] lg:min-h-[480px] lg:aspect-auto rounded-[20px] lg:rounded-[28px] bg-cover bg-no-repeat flex-1 bg-left overflow-clip [container-type:size]"
            style={{ backgroundImage: 'url("/site/stage.webp")' }}
          >
            <div ref={winRef} onClick={onAppClick} onPointerMove={(e) => {
                const r = appRef.current?.getBoundingClientRect()
                if (r && id === "lens") setPtr({ x: ((e.clientX - r.left) * APP_W) / r.width, y: ((e.clientY - r.top) * APP_W) / r.width })
              }} onPointerLeave={() => setPtr(null)} className="absolute left-3 top-3 w-[calc(100cqw_-_24px)] lg:left-6 lg:top-6 lg:w-[min(89.4cqw,calc((100cqh_-_164px)*1.6))] aspect-[1.6] overflow-hidden rounded-[12px] [background-color:var(--ground)] shadow-[0_0_0_1px_rgb(33_32_28/0.12),0_2px_4px_var(--dev-shadow),0_24px_60px_var(--dev-shadow)]">
              <motion.div ref={appRef} initial={false} animate={{ x: -k.x * zoom, y: -k.y * zoom, scale: zoom }} transition={{ duration: 0.7, ease: camEase }} className="absolute left-0 top-0 h-[800px] w-[1280px] origin-top-left">
                <AnimatePresence initial={false}>
                  <motion.div key={chapters[active].id} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.4, ease }} className="absolute inset-0">
                    <SnipApp ch={id} t={t} copied={id === "styles" ? copied : ""} ptr={paused && id === "lens" ? ptr : null} />
                  </motion.div>
                </AnimatePresence>
                <Glow ch={id} t={t} root={appRef} />
                <Cursor ch={id} t={t} hidden={paused || id === "agent"} root={appRef} follow={id === "lens" ? lensCursor(t) : undefined} />
              </motion.div>
            </div>
            {/* Phones have no room for the resting terminal peek: it only appears in the agent chapter. */}
            <div className={id === "agent" ? undefined : "max-lg:hidden"}>
  <Cli t={id === "agent" ? t : 0} on={id === "agent"} up={id === "agent" && t > 0.15} peekY={peekY} />
            </div>
            <AnimatePresence>
              {paused && (
                <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 6 }} transition={{ duration: 0.2, ease }} className="pointer-events-none absolute bottom-6 left-6 z-30 flex h-8 items-center gap-2 rounded-full px-3 text-[13px] font-medium [background-color:color-mix(in_oklab,var(--card)_85%,transparent)] [color:var(--ink-12)] shadow-[0_1px_2px_rgb(33_32_28/0.12),0_0_0_1px_rgb(33_32_28/0.08)] backdrop-blur-md">
                  <span className="size-3.5 [color:var(--ink-11)]">
                    <Icon d={IC.pause} />
                  </span>
                  Paused <span className="[color:var(--ink-10)]">· <span className="[@media(hover:none)]:hidden">move away</span><span className="hidden [@media(hover:none)]:inline">tap</span> to resume</span>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
        <div className="flex flex-col gap-4 lg:hidden">
          <div role="tablist" aria-label="Chapters" className="-mr-(--g) flex snap-x gap-2 overflow-x-auto pr-(--g) [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {chapters.map((c, i) => (
              <button
                key={c.id}
                ref={(el) => {
                  tabs.current[i] = el
                }}
                type="button"
                role="tab"
                aria-selected={i === active}
                onClick={() => seek(i)}
                className="flex h-10 shrink-0 snap-start items-center gap-2 rounded-full px-4 text-sm leading-none font-semibold whitespace-nowrap transition-[background-color,color,box-shadow,transform] duration-200 active:scale-95 aria-selected:[background-color:var(--dev-pencil)] aria-selected:[color:var(--ink-1)] aria-[selected=false]:[background-color:var(--collage-sheet)] aria-[selected=false]:[color:var(--play-ink-soft)] aria-[selected=false]:shadow-[inset_0_0_0_1px_var(--dev-fiber)]"
              >
                <span className={"[font-family:var(--gallery-mono)] text-xs font-medium " + (i === active ? "[color:var(--dev-sky)]" : "[color:var(--ink-11)]")}>{c.num}</span>
                {SHORT[c.id]}
              </button>
            ))}
          </div>
          <div className="pixel-box is-card flex flex-col gap-3 px-5 pt-5 pb-6">
            <div className="h-1 w-full overflow-hidden rounded-full [background-color:var(--dev-fiber)]">
              <div className="h-full rounded-full [background-color:var(--dev-blue)]" style={{ width: `${Math.min(100, (t / chapters[active].dur) * 100)}%` }} />
            </div>
            <AnimatePresence mode="wait" initial={false}>
              <motion.div key={id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.25, ease }} className="flex flex-col gap-2.5">
                <span className="[color:var(--dev-pencil)] [font-family:var(--play-display)] text-2xl font-bold leading-[1.1] tracking-[-0.7px]">{chapters[active].title}</span>
                <span className="[color:var(--play-ink-soft)] text-[15px] leading-[1.55]">{chapters[active].desc}</span>
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </MotionConfig>
    </div>
  )
}
