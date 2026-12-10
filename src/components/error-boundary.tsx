import { Button } from "@straye/ui";
import { Component, type ReactNode } from "react";
import { errorMessage } from "~/lib/format";
import { RpcError } from "~/lib/rpc";
import { EmptyState } from "./empty-state";

export function isSignedOutError(error: unknown) {
  if (error instanceof RpcError) return error.status === 401 || error.code === "forbidden";
  return error instanceof Error && error.message.includes('"code":"forbidden"');
}

export class ScreenErrorBoundary extends Component<{ children: ReactNode; resetKey?: string }, { error: unknown }> {
  state = { error: null as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  componentDidUpdate(previous: { resetKey?: string }) {
    if (previous.resetKey !== this.props.resetKey && this.state.error !== null) this.setState({ error: null });
  }

  render() {
    if (this.state.error === null) return this.props.children;
    if (isSignedOutError(this.state.error)) throw this.state.error;
    return (
      <div className="flex flex-1 items-center justify-center">
        <EmptyState
          title="This screen didn't load"
          body={errorMessage(this.state.error)}
          action={
            <Button variant="primary" onClick={() => this.setState({ error: null })}>
              Try again
            </Button>
          }
        />
      </div>
    );
  }
}

export class SignedOutBoundary extends Component<
  { children: ReactNode; fallback: ReactNode; onSignedOut: () => void },
  { error: unknown }
> {
  state = { error: null as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  componentDidCatch(error: unknown) {
    if (isSignedOutError(error)) this.props.onSignedOut();
  }

  render() {
    if (this.state.error === null) return this.props.children;
    if (!isSignedOutError(this.state.error)) throw this.state.error;
    return this.props.fallback;
  }
}
