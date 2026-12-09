---
slug: a-pond-behind-the-page
title: A pond behind the page
description: The background of this site is a ripple simulation on the GPU, drawn in glyphs, with koi under the surface and lily pads on top. How it works.
date: 2026-12-09
tag: engineering
tags: webgl, shaders, javascript, rendering
---

Drag your cursor across this page and the background parts around it. Rest it near a fish for a moment and the fish swims over to see what you are. Click on open water and a pellet drops in with a splash: the nearest koi bolts, circles, thinks better of it, and comes back to eat. In testing that took about seven seconds, and I never wrote it. It happens because a fish can be startled and hungry at the same time, and the two urges take turns.

All of it is drawn in the same 11-pixel characters as the text you're reading. There is no video, no sprite sheet, no picture of water anywhere. It's a pond made of punctuation, and it's the most fun I've had on this site.

## The plan was wind

The first design was a flow field: lanes of glyphs leaning at an angle, each wiggling at its own wavelength, bending around the cursor like a current around a stone. It was pretty, and it forgot you the instant you stopped moving. I wanted the page to hold a touch for a second or two and let it spread, the way water does, so the lanes became a ripple simulation.

The file is still called `currents.js`. If your browser can't run WebGL2, it falls back to a still frame of those original leaning lanes, the last place they live.

## Water is two lines of shader

Under the glyphs sits a grid of floating-point numbers on the GPU, about 200 by 120 cells on a laptop. Each cell remembers two things: how high the water is now, and how high it was a moment ago. Every step, each cell takes half the sum of its four neighbours and subtracts its own past, which is the wave equation, and the whole surface is multiplied by 0.991 so the ripples fade. Run that 64 times a second and a ripple lives about 1.2 seconds and travels about 300 pixels a second. I tuned those numbers for an embarrassingly long time.

Your cursor is a stick dragged through the water. A click is a stone. Roughly once a second a raindrop falls on its own, so the pond is never perfectly flat when you arrive.

My favourite rule is one nobody will consciously notice. Every card on the page, like the availability box or the agent trace, is an island: inside it the water is held still. That alone makes a ripple bounce off the card's edge and wrap around its corners like water around a dock post, and the background starts to feel like it's *under* the page instead of painted behind it.

## What you see is the floor

Draw the water's height directly and you get grey smudges. A real pool looks alive because of the bright, shifting web of light on its floor, the caustics, which the waves above keep focusing and tearing apart. So the picture is the pool floor: a caustic pattern in the spirit of the classic water shaders, refracted by the slope of the surface above it, so every ripple visibly bends the light beneath. The glyphs turn to follow the wave crests (`|`, `/`, `-`, `\`), and wherever the surface tilts toward the light they catch copper. Now and then a crest throws a glint, a `*` or a `+` that twinkles.

Doing all of that per pixel would cost millions of calculations a frame and would look like a shader demo instead of text. So the work is split into three passes. The first steps the water forward. The second decides, once per glyph cell, which character belongs there, how bright, how copper, how moss, and writes the answer into a tiny texture. The third runs per pixel and only looks up its cell's character in an atlas baked from IBM Plex Mono. The expensive thinking happens a few thousand times a frame instead of a few million.

A background has to know its place, too. The column you read in is calmed to about 40% strength, and long-form pages like this one dim the whole field by half. With reduced motion on, you get one still frame. Without float textures you get the caustics but no ripples, without WebGL2 you get the canvas-2D still, and if anything at all throws an error, the canvas deletes itself and the page reads exactly as it would without it.

## Then I put fish in it

The koi were the part I was most afraid of, and they're the part I love now. Each fish is a chain of 18 points. The head is steered by a few small urges: wander, keep off the cards, keep your distance from the other fish, go for food, investigate a cursor that has rested for more than half a second, and scatter from one that crosses within 150 pixels at more than 900 pixels a second. The body follows the head like a rope, with a tail beat on top that kicks a little faster as the fish speeds up. There is no animation anywhere. Every movement you see is those urges arguing.

They are drawn by the same shader as the water, in the same grid, so they're made of glyphs too, and they live *under* the surface. The waves bend them. They cast a shadow on the floor, below and to the right. As they swim, each one pushes a wake back into the simulation, so a fish leaves ripples you can watch spread. There are three breeds: kohaku with copper patches, tancho with a single copper crown, and ogon in solid copper.

A fish drawn in the same strokes as the water would vanish into it, so each body carries a thin band of empty, still water around it. The gap draws the outline, which is also how a fish looks from above a real pond.

## Lily pads, last

On wide screens the pads float out in the side margins, where they can't drift behind a paragraph. On narrow ones they shrink, fade, and wander where they like. The water beneath a pad is held almost still, so ripples bend around it the way they bend around the cards, while the waves rock the pad itself. A fast cursor or a passing fish shoves them aside, and one or two of them carry a lotus. The leaves got their own green, a little deeper than the site's moss.

## What it costs

The whole pond is one file of plain JavaScript with no dependencies, about 54 KB and 18 KB gzipped. I measured the koi in a software-rendered browser, the worst case I could set up, and they cost about 4% of the frame rate there. On a real graphics card you won't be able to tell.

The planet that used to turn behind every page still lives on the [404 page](/this-page-does-not-exist), and [how it's drawn](/writing/drawing-the-sky-in-ascii) is its own post. This one you can just go and play with. Click some open water and wait for a fish.
