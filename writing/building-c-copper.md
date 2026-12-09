---
slug: building-c-copper
title: Building c-copper: what a web framework in C teaches you
description: The server behind this page is about 4,000 lines of C99 I wrote myself. Why I did it, which decisions held up, and how fast it turned out to be.
date: 2026-07-25
tag: systems
tags: c99, mvc, pthreads, wasmoon
---

The page you're reading was routed, rendered and sent by about 4,000 lines of C99 that I wrote. Nothing sits in front of it doing the real work, and there's no framework underneath. The only libraries are libcurl, which sends the contact form's email, and zlib, which gzips responses. Everything from `accept()` to the last byte of HTML is code in one repo.

C is the wrong tool for a portfolio site, and I knew that going in. I've spent seven years shipping on .NET and Angular, where the socket loop, the router and the view engine are all somebody else's excellent work, and I wanted to see what actually lives under the abstractions I lean on every day. The only way I trust to find out is to build the whole request lifecycle myself and then keep it alive in production.

## The shape of the thing

c-copper is a small MVC framework: a pthread-per-request socket loop, a linked-list middleware chain (logging → static files → rate limiting → CSRF → router), a route table with `{param}` binding matched with `strtok_r`, and a handlebars-style template engine that renders the page and then its layout. Controllers are plain C functions behind an `ACTION` macro. Views are HTML files with `{{key}}`, `{{{key}}}`, `#if`/`else`, `#each`, `@layout` and `@csrf`.

The browser side is its own experiment. A page that needs interactivity declares a module written in Lunar, my typed Lua, which compiles to plain Lua at build time. A wasmoon build of the Lua VM boots in the browser, fetches only that page's module, and drives the DOM through signals and hyperscript. There's no React and no virtual DOM, only about a hundred lines of reactive runtime.

## Decisions I'd make again

**Thread-per-request over an event loop.** An event loop scales better, and I knew that too. It also turns every handler into a state machine, and the whole point of this project was being able to hold the full request lifecycle in my head at once. The numbers below show the simple model is nowhere near this site's bottleneck.

**A template engine with six directives.** Escaped and raw substitution, conditionals, loops, a layout marker and a CSRF token. No partials, filters or expression language. Every feature a template engine grows is a parser bug you haven't met yet, and six directives were enough to build every page here.

**Build-time everything.** Tailwind compiles to one static stylesheet (72 KB, 14 KB gzipped), and these articles are markdown turned into HTML before the server ever starts. That leaves the server a single job: match a route, fill a template, write bytes.

## What the numbers say

I measured it with `hey` at 50 concurrent connections on an Intel N100 under WSL2, hardware I picked for being unimpressive:

- ~1,900 requests/second for fully rendered dynamic pages
- ~3,700 requests/second for static files
- p50 latency 23ms, p99 65ms under that load

A thread-per-request C server on a four-core mini-PC chip outruns anything a portfolio will ever see, by a wide margin. Most of the scaling machinery we reach for by default solves problems most systems don't have yet.

## What building it taught me

It took far longer than Next.js would have, and the extra hours are where the learning happened. Writing an HTTP parser makes you better at debugging anyone's HTTP stack. Writing a template engine shows you exactly how injection bugs get in: the first version of my `{{key}}` didn't escape HTML. It does now, `{{{key}}}` is the explicit raw form, and slugs are still checked against allowlists compiled into the binary. Writing the thread dispatch made connection-pool tuning in .NET stop feeling like folklore.

My day job is .NET, Angular and applied AI, in systems where conservative framework choices are usually the correct ones. When one of those abstractions leaks, c-copper is the reason I know where to start digging.

Source is on [GitHub](https://github.com/aag2807/copper-portfolio), and the architecture diagrams are in [the c-copper case study](/projects/c-copper).
