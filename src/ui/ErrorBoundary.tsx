import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  /** Short name of the region, shown in the fallback ("source view", "3D view"). */
  region: string;
  children: ReactNode;
  /** Called when the user dismisses the failed region (e.g. close the panel). */
  on_close?: () => void;
  /** Another way to the same thing, offered beside Try again. */
  instead?: { label: string; run: () => void };
  /** Changing this value clears a previous failure (e.g. a different file). */
  resetKey?: unknown;
}

interface State {
  error: Error | null;
  resetKey: unknown;
}

/**
 * Contains a failure to one region of the interface so that, for example, a
 * source-viewer error cannot unmount the 3D view and leave a black window.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    if (props.resetKey !== state.resetKey) return { error: null, resetKey: props.resetKey };
    return null;
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[Spectra] ${this.props.region} failed:`, error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="region-error" role="alert">
        <strong>The {this.props.region} stopped working.</strong>
        <span className="mono region-error__detail">{error.message}</span>
        <span className="region-error__actions">
          <button className="btn" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
          {this.props.instead && (
            <button className="btn" onClick={this.props.instead.run}>
              {this.props.instead.label}
            </button>
          )}
          {this.props.on_close && (
            <button className="btn" onClick={this.props.on_close}>
              Close
            </button>
          )}
        </span>
      </div>
    );
  }
}
