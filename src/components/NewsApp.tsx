"use client";

import {
  useCallback,
  useEffect,
  useMemo,
} from "react";
import dynamic from "next/dynamic";
import { useFeedQuery } from "@/hooks/useFeedQuery";
import { useNewsPrefs } from "@/hooks/useNewsPrefs";
import { useSearchField } from "@/hooks/useSearchField";
import { useBackToTop } from "@/hooks/useBackToTop";
import { useReaderCategories } from "@/hooks/useReaderCategories";
import { useReaderResults } from "@/hooks/useReaderResults";
import { useReaderStoryActions } from "@/hooks/useReaderStoryActions";
import { useSeenStories } from "@/hooks/useSeenStories";
import { useArchiveActions, useArchiveData, usePreferencesActions, usePreferencesData } from "./AppProviders";
import { useChrome } from "./ChromeProvider";
import { AppShell } from "./AppShell";
import { ReaderToolbar } from "./ReaderToolbar";
import { ReaderFeedback } from "./ReaderFeedback";
import { ReaderContent } from "./ReaderContent";
import { ReaderOverlays } from "./ReaderOverlays";
import { ReaderIntro } from "./ReaderIntro";
import { ReaderReturnBar } from "./ReaderReturnBar";
import {
  dismissFirstRunHint,
  FirstRunReaderHint,
  useFirstRunSetupGate,
} from "./FirstRunSetup";

const FirstRunSetup = dynamic(
  () => import("./FirstRunSetup").then((mod) => mod.FirstRunSetup),
  { ssr: false }
);
import { useAuth } from "./AuthProvider";

const EMPTY_SOURCE_IDS: string[] = [];

export function NewsApp() {
  const { prefs } = usePreferencesData();
  const { updatePrefs } = usePreferencesActions();
  const { status: authStatus, profile } = useAuth();
  const { setupOpen, hintVisible, refresh: refreshSetupGate } = useFirstRunSetupGate(
    prefs,
    authStatus,
    profile
  );
  const { archive } = useArchiveData();
  const { updateArchive } = useArchiveActions();
  const { openSettings, setReaderSlash } = useChrome();
  const { topic, persist, changeTopic, onSearchChange } = useNewsPrefs(updatePrefs);
  const showBackToTop = useBackToTop();
  const { seenIds, markSeen, toggleSeen } = useSeenStories();
  const actions = useReaderStoryActions({
    updateArchive,
    previewMode: prefs?.articlePreviewMode,
    persist,
    onMarkSeen: markSeen,
  });
  const limit = prefs?.limit ?? 10;
  const hours = prefs?.hours ?? 24;
  const {
    sources: currentSources,
    loading,
    refreshing,
    error,
    refresh,
    retrySource,
    reorderSources,
  } = useFeedQuery({
    sourceOrder: prefs?.sourceOrder ?? EMPTY_SOURCE_IDS,
    hiddenSources: prefs?.hiddenSources ?? EMPTY_SOURCE_IDS,
    limit,
    hours,
    topic,
    customSources: prefs?.customSources,
  });

  const { deferredSearch, changeSearch, focusSearch } = useSearchField({
    prefs,
    onSearchChange,
    refresh,
  });

  // Register Reader slash commands. Only clear on unmount — clearing on every
  // dependency change retriggered Chrome state and looped the tree.
  useEffect(() => {
    if (!prefs) return;
    const busy = loading || refreshing;
    setReaderSlash((previous) => {
      if (
        previous &&
        previous.topic === topic &&
        previous.sources === currentSources &&
        previous.busy === busy
      ) {
        return previous;
      }
      return {
        topic,
        sources: currentSources,
        busy,
        onTopic: changeTopic,
        onSearch: changeSearch,
        onRefresh: () => {
          void refresh();
        },
        onFocusSearch: focusSearch,
      };
    });
  }, [
    prefs,
    topic,
    currentSources,
    loading,
    refreshing,
    changeTopic,
    changeSearch,
    refresh,
    focusSearch,
    setReaderSlash,
  ]);

  useEffect(() => () => setReaderSlash(null), [setReaderSlash]);

  const onReorder = useCallback(
    (orderedIds: string[]) => {
      if (!prefs) return;
      const displayed = new Set(orderedIds);
      const nextOrder: string[] = [];
      let orderedIndex = 0;
      for (const id of prefs.sourceOrder) {
        nextOrder.push(
          displayed.has(id) ? (orderedIds[orderedIndex++] ?? id) : id
        );
      }
      for (const id of orderedIds) {
        if (!nextOrder.includes(id)) nextOrder.push(id);
      }
      persist({ sourceOrder: nextOrder });
      reorderSources(nextOrder);
    },
    [prefs, persist, reorderSources]
  );

  const {
    categoriesOpen, setCategoriesOpen, categoryOptions, activeCategories,
    categoryScoped, toggleCategory, multiSelect, changeMultiSelect, clearCategories,
  } = useReaderCategories(currentSources, prefs?.customSources);

  const savedArticleIds = useMemo(
    () => new Set((archive?.items ?? []).map((item) => item.articleId)),
    [archive]
  );
  const collapsedSources = useMemo(
    () => new Set(prefs?.collapsedSources ?? EMPTY_SOURCE_IDS),
    [prefs?.collapsedSources]
  );
  const toggleCollapse = useCallback(
    (sourceId: string) => {
      updatePrefs((current) => {
        const exists = current.collapsedSources.includes(sourceId);
        return {
          ...current,
          collapsedSources: exists
            ? current.collapsedSources.filter((id) => id !== sourceId)
            : [...current.collapsedSources, sourceId],
        };
      });
    },
    [updatePrefs]
  );
  const saveWatch = useCallback(() => {
    const term = deferredSearch.trim().slice(0, 80);
    if (!term) return;
    updatePrefs((current) => {
      if (current.keywordWatches.some((w) => w.toLowerCase() === term.toLowerCase())) {
        return current;
      }
      return {
        ...current,
        keywordWatches: [...current.keywordWatches, term].slice(0, 20),
      };
    });
  }, [deferredSearch, updatePrefs]);
  const removeWatch = useCallback(
    (term: string) => {
      updatePrefs((current) => ({
        ...current,
        keywordWatches: current.keywordWatches.filter(
          (w) => w.toLowerCase() !== term.toLowerCase()
        ),
      }));
    },
    [updatePrefs]
  );
  const canSaveWatch = Boolean(
    prefs &&
    deferredSearch.trim() &&
    prefs.keywordWatches.length < 20 &&
    !prefs.keywordWatches.some(
      (w) => w.toLowerCase() === deferredSearch.trim().toLowerCase()
    )
  );
  const {
    visible, matchCount, matchSourceCount, failedSources,
    configuredSourceCount, statusText, emptyMessage,
    hiddenSeenCount, watchMatches,
  } = useReaderResults({
    sources: currentSources,
    scopedSources: categoryScoped,
    search: deferredSearch,
    prefs,
    topic,
    loading,
    seenIds,
  });

  if (!prefs) {
    return (
      <AppShell section="reader">
        <ReaderIntro />
      </AppShell>
    );
  }

  return (
    <AppShell
      section="reader"
    >
      <ReaderToolbar
        prefs={prefs}
        topic={topic}
        changeTopic={changeTopic}
        persist={persist}
        openSettings={openSettings}
        refresh={refresh}
        loading={loading}
        refreshing={refreshing}
        categoriesOpen={categoriesOpen}
        setCategoriesOpen={setCategoriesOpen}
        categoryOptions={categoryOptions}
        activeCategories={activeCategories}
        multiSelect={multiSelect}
        changeMultiSelect={changeMultiSelect}
        toggleCategory={toggleCategory}
      />

      <FirstRunReaderHint
        visible={hintVisible}
        onDismiss={() => {
          dismissFirstRunHint();
          refreshSetupGate();
        }}
      />

      <ReaderFeedback
        statusText={statusText}
        loading={loading}
        refreshing={refreshing}
        activeCategories={activeCategories}
        clearCategories={clearCategories}
        search={deferredSearch}
        matchCount={matchCount}
        matchSourceCount={matchSourceCount}
        hiddenSeenCount={hiddenSeenCount}
        hideSeen={prefs.hideSeen}
        onShowRead={() => persist({ hideSeen: false })}
        watchMatches={watchMatches}
        canSaveWatch={canSaveWatch}
        onSaveWatch={saveWatch}
        onSelectWatch={(term) => changeSearch(term)}
        onRemoveWatch={removeWatch}
        error={error}
        refresh={refresh}
        failedSources={failedSources}
      />

      <ReaderContent
        prefs={prefs}
        topic={topic}
        loading={loading}
        sources={currentSources}
        visible={visible}
        search={deferredSearch}
        matchCount={matchCount}
        emptyMessage={emptyMessage}
        configuredSourceCount={configuredSourceCount}
        clearSearch={() => changeSearch("")}
        openSources={() => openSettings("sources")}
        refresh={refresh}
        onReorder={onReorder}
        onRetry={retrySource}
        collapsedSources={collapsedSources}
        onToggleCollapse={toggleCollapse}
        savedArticleIds={savedArticleIds}
        seenArticleIds={seenIds}
        onToggleSeen={toggleSeen}
        onSave={actions.saveStory}
        onShare={actions.shareStory}
        onOpen={actions.openStory}
      />

      <ReaderOverlays prefs={prefs} actions={actions} />

      <ReaderReturnBar show={showBackToTop} statusText={statusText} />

      <FirstRunSetup
        key={setupOpen ? "first-run-open" : "first-run-closed"}
        open={setupOpen}
        prefs={prefs}
        onUpdatePrefs={(update) => updatePrefs(update)}
        onFinished={refreshSetupGate}
      />
    </AppShell>
  );
}
