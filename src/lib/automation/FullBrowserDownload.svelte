<script lang="ts">
  import { t } from "$lib/i18n/i18n.ts";
  import { FULL_BROWSER_BUILD, type FullBrowserState } from "$lib/automation/full-browser.ts";
  import { downloadPercent, megabytes } from "$lib/shared-shell/app-update-context.ts";

  export let state: FullBrowserState;
  /** The source's last run could not start the browser, so a new download is offered. */
  export let didNotStart: boolean;

  const total = megabytes(FULL_BROWSER_BUILD.size);
  // Once offered, the panel stays to say that the browser is ready.
  let offered = false;

  $: copy = $t.automation.fullBrowser;
  $: if (state.status !== "ready") offered = true;
  $: working = state.status === "downloading" || state.status === "installing";
  $: percent = state.status === "downloading" ? downloadPercent(state.received, FULL_BROWSER_BUILD.size) : 100;

  function download() {
    // The pushed state says what happened, a failure included.
    void window.octopusBeak.fullBrowser.download().catch(() => undefined);
  }
</script>

{#if offered || didNotStart}
  <section class="full-browser" aria-labelledby="full-browser-title" data-status={state.status}>
    <div>
      <h4 data-credential-focus="browser" id="full-browser-title" tabindex="-1">{copy.title}</h4>
      <p>{copy.description(total, megabytes(FULL_BROWSER_BUILD.unpackedSize))}</p>
    </div>

    {#if state.status !== "ready" || !offered}
      <div class="full-browser-actions">
        <button class="button secondary" type="button" disabled={working} onclick={download}>
          {state.status === "downloading"
            ? copy.downloading
            : state.status === "installing"
              ? copy.installing
              : state.status === "failed"
                ? copy.retry
                : state.status === "ready" ? copy.replace(total) : copy.download(total)}
        </button>
        {#if state.status === "downloading"}
          <span class="full-browser-figure">{copy.progress(megabytes(state.received), total)}</span>
        {/if}
      </div>
    {/if}

    {#if working}
      <div
        class="full-browser-track"
        role="progressbar"
        aria-label={copy.title}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      ><span style:width={`${percent}%`}></span></div>
      <p>{copy.background}</p>
    {/if}

    <p class="full-browser-result" aria-live="polite">
      {#if state.status === "ready" && offered}
        <span class="full-browser-ok">{copy.ready}</span>
      {:else if state.status === "ready"}
        <span class="full-browser-error">{copy.didNotStart}</span>
      {:else if state.status === "failed"}
        <span class="full-browser-error">{copy.failures[state.code]}</span>
      {/if}
    </p>
  </section>
{/if}

<style>
  .full-browser {
    display: grid;
    gap: var(--space-3);
    padding: var(--space-4) var(--space-5);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
  }

  .full-browser h4 {
    margin: 0 0 var(--space-1);
    font-size: 15px;
    outline: none;
  }

  .full-browser p {
    margin: 0;
    color: var(--muted);
    font-size: 13px;
    line-height: 1.55;
  }

  .full-browser-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-3);
  }

  .full-browser-actions .button {
    min-height: 36px;
  }

  .full-browser-figure {
    color: var(--muted);
    font-family: var(--font-mono);
    font-size: 13px;
    font-variant-numeric: tabular-nums;
  }

  .full-browser-track {
    height: 6px;
    overflow: hidden;
    border-radius: 999px;
    background: var(--border);
  }

  .full-browser-track > span {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: var(--fg);
    transition: width 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
  }

  .full-browser-result:empty {
    display: none;
  }

  .full-browser-ok {
    color: var(--success);
  }

  .full-browser-error {
    color: var(--danger);
  }

  @media (prefers-reduced-motion: reduce) {
    .full-browser-track > span { transition: none; }
  }
</style>
