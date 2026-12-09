#include "../src/controller.h"
#include "../src/static.h"
#include "../src/view.h"

#include <stdio.h>

ACTION(home_index)
{
    ViewData data[] = {
        {"title", "text", "AI Engineer · LLM and agent systems · TypeScript, .NET", NULL},
        {"description", "text",
         "Alvaro Guzman, AI engineer: RAG and agent developer tooling at Clarika, and an on-prem LLM gateway for a bank with zero data egress. 7+ years of TypeScript and .NET, 60+ payment integrations. Open to one full-time role; UTC−4.",
         NULL},
        {"path", "text", str_cstr(&req->path), NULL},
        {"alpine", "text", "1", NULL},   /* terminal */
        {"creation", "text", "1", NULL}, /* the hands in the hero */
        {NULL, NULL, NULL, NULL},
    };
    response_status(res, 200, "OK");
    render_view(res, "home/index.html", data);
}

ACTION(home_workshop)
{
    ViewData data[] = {
        {"title", "text", "Workshop", NULL},
        {"path", "text", str_cstr(&req->path), NULL},
        {"description", "text",
         "Everything Alvaro Guzman has built, in one index: payments and banking case studies, the c-copper C server, AI tools, web runtimes and games.",
         NULL},
        {NULL, NULL, NULL, NULL},
    };
    response_status(res, 200, "OK");
    render_view(res, "home/workshop.html", data);
}

ACTION(home_contact)
{
    ViewData data[] = {
        {"title", "text", "Contact", NULL},
        {"path", "text", str_cstr(&req->path), NULL},
        {"description", "text",
         "Hire Alvaro Guzman, AI engineer (Santo Domingo, UTC−4): one full-time senior IC role. Replies within 24 hours.",
         NULL},
        {"alpine", "text", "1", NULL}, /* contact form */
        {NULL, NULL, NULL, NULL},
    };
    response_status(res, 200, "OK");
    render_view(res, "home/contact.html", data);
}

ACTION(home_counter)
{
    ViewData data[] = {
        {"title", "text", "Counter", NULL},
        {"path", "text", str_cstr(&req->path), NULL},
        {"description", "text",
         "A reactive counter written in Lunar, typed Lua, compiled to Lua and running in the browser on wasmoon (Lua 5.4 in WebAssembly). One typed signal, no virtual DOM.",
         NULL},
        {"luaModule", "text", "pages/counter", NULL},
        {NULL, NULL, NULL, NULL},
    };
    response_status(res, 200, "OK");
    render_view(res, "home/counter.html", data);
}

ACTION(home_todolist)
{
    ViewData data[] = {
        {"title", "text", "Todos", NULL},
        {"path", "text", str_cstr(&req->path), NULL},
        {"description", "text",
         "A todo list written in Lunar, typed Lua, running in the browser on wasmoon (Lua 5.4 in WebAssembly). Typed signals and one effect re-render the list.",
         NULL},
        {"luaModule", "text", "pages/todolist", NULL},
        {NULL, NULL, NULL, NULL},
    };
    response_status(res, 200, "OK");
    render_view(res, "home/todolist.html", data);
}

ACTION(home_playground)
{
    ViewData data[] = {
        {"title", "text", "Lunar playground", NULL},
        {"path", "text", str_cstr(&req->path), NULL},
        {"description", "text",
         "The Lunar compiler, built to WebAssembly: type errors as you type, hover types, completion, the emitted Lua line by line, share links, and a sandboxed Lua 5.4 engine to run it.",
         NULL},
        {"luaModule", "text", "pages/playground", NULL},
        {"sky", "text", "dim", NULL}, /* dense page: the background dims */
        {NULL, NULL, NULL, NULL},
    };
    response_status(res, 200, "OK");
    render_view(res, "home/playground.html", data);
}

ACTION(home_reconcile)
{
    ViewData data[] = {
        {"title", "text", "Reconciliation checker", NULL},
        {"path", "text", str_cstr(&req->path), NULL},
        {"description", "text",
         "Match an internal payments ledger against a provider settlement report, by reference, in typed Lunar running as Lua in the browser. Planted discrepancies, live verdicts, integer cents.",
         NULL},
        {"luaModule", "text", "pages/reconcile", NULL},
        {"sky", "text", "dim", NULL}, /* dense page: the background dims */
        {NULL, NULL, NULL, NULL},
    };
    response_status(res, 200, "OK");
    render_view(res, "home/reconcile.html", data);
}

/* Crawler files live in public/; 404 until they exist. */
ACTION(home_robots)
{
    if (!static_send_file(req, res, "public/robots.txt", "text/plain; charset=utf-8"))
        render_not_found(res);
}

ACTION(home_sitemap)
{
    if (!static_send_file(req, res, "public/sitemap.xml", "application/xml; charset=utf-8"))
        render_not_found(res);
}
