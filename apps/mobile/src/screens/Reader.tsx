import { collectDocumentAssetHashes, type CloudDocument } from '@clipopo/shared';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Platform, Text, View } from 'react-native';
import { WebView, type WebViewProps } from 'react-native-webview';
import { ArrowLeftIcon, ArrowsClockwiseIcon } from 'phosphor-react-native';
import { SessionExpired, type MobileClient } from '../api';
import {
  playbackReply,
  playerControls,
  readingHtml,
  renewPlayer,
  timelineTrack,
  webLink,
} from '../reader/html';
import type { SummaryResult } from '../reader/video-summary';
import { VideoSummary } from './VideoSummary';
import { Button, message, s, usePalette } from '../ui';

// iOS needs document-start injection on pages without a message bridge.
const readerScript: Pick<
  WebViewProps,
  'injectedJavaScriptBeforeContentLoaded' | 'injectedJavaScript'
> =
  Platform.OS === 'ios'
    ? { injectedJavaScriptBeforeContentLoaded: playerControls }
    : { injectedJavaScript: playerControls };

interface ReaderProps {
  doc: CloudDocument;
  client: MobileClient;
  onClose: () => void;
  onAnalysis: (result: SummaryResult) => void;
  onEdit: () => void;
  onError: (error: unknown) => void;
}

export function Reader({ doc, client, onClose, onEdit, onError, onAnalysis }: ReaderProps) {
  const c = usePalette();
  const web = useRef<WebView<WebViewProps>>(null);
  const [page, setPage] = useState<{
    source: { html: string };
    onMessage?: WebViewProps['onMessage'];
  }>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    async function load() {
      setError('');
      const hashes = collectDocumentAssetHashes([], doc.contentMd, doc.mediaManifest);
      const urls = new Map<string, string>();
      const track = timelineTrack(doc)?.blobHash?.toLowerCase();
      let expiresAt: string | undefined;
      const failures: string[] = [];
      for (let i = 0; i < hashes.length && active; i += 6) {
        await Promise.all(
          hashes.slice(i, i + 6).map(async (hash) => {
            try {
              const signed = await client.asset(hash);
              urls.set(hash, signed.url);
              if (hash === track) expiresAt = signed.expiresAt;
            } catch (e) {
              if (e instanceof SessionExpired) throw e;
              failures.push(message(e));
            }
          }),
        );
      }
      if (!active) return;
      if (failures.length) setError(failures.length + ' 个附件无法读取，' + failures[0]);
      const source = { html: readingHtml(doc, urls, expiresAt) };
      if (!track || !expiresAt) return setPage({ source });
      setPage({
        source,
        onMessage({ nativeEvent }) {
          if (!active || nativeEvent.data !== renewPlayer) return;
          void client
            .asset(track)
            .then((signed) => {
              if (active) web.current?.injectJavaScript(playbackReply(signed));
            })
            .catch((e: unknown) => {
              if (!active) return;
              if (e instanceof SessionExpired) onError(e);
              else web.current?.injectJavaScript(playbackReply({ error: message(e) }));
            });
        },
      });
    }
    void load().catch((e: unknown) => {
      if (!active) return;
      if (e instanceof SessionExpired) onError(e);
      else setError(message(e));
    });
    return () => {
      active = false;
    };
  }, [doc, client, revision, onError]);
  return (
    <View style={s.flex}>
      <View style={s.head}>
        <Button icon={ArrowLeftIcon} iconOnly title="返回" onPress={onClose} />
        <Text style={[s.meta, s.flex, { color: c.muted }]} numberOfLines={1}>
          {doc.deletedAt ? '回收站' : doc.folderPath || '资料库'}
        </Text>
        <Button
          icon={ArrowsClockwiseIcon}
          iconOnly
          title="刷新阅读页和附件"
          onPress={() => setRevision((v) => v + 1)}
        />
        <Button title={doc.deletedAt ? '恢复' : '整理'} onPress={onEdit} />
      </View>
      <VideoSummary doc={doc} client={client} onError={onError} onReady={onAnalysis} />
      {error ? (
        <Text style={[s.notice, { color: c.danger }]} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
      {page ? (
        <WebView<WebViewProps>
          ref={web}
          source={page.source}
          onMessage={page.onMessage}
          mediaPlaybackRequiresUserAction={!page.onMessage}
          startInLoadingState
          renderLoading={() => (
            <View
              style={{
                position: 'absolute',
                inset: 0,
                backgroundColor: c.paper,
                justifyContent: 'center',
              }}
            >
              <ActivityIndicator color={c.accent} accessibilityLabel="正在打开正文" />
            </View>
          )}
          style={{ backgroundColor: c.paper }}
          allowsInlineMediaPlayback
          {...readerScript}
          originWhitelist={['*']}
          allowFileAccess={false}
          javaScriptCanOpenWindowsAutomatically={false}
          domStorageEnabled={false}
          cacheEnabled={false}
          onError={(event) => setError(event.nativeEvent.description)}
          onShouldStartLoadWithRequest={({ url }) => {
            if (url === 'about:blank') return true;
            const safe = webLink(url);
            if (safe) void Linking.openURL(safe).catch((e: unknown) => setError(message(e)));
            return false;
          }}
        />
      ) : (
        !error && <ActivityIndicator color={c.accent} />
      )}
    </View>
  );
}
