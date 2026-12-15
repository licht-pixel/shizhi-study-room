import { Component } from "react";
export class ErrorBoundary extends Component {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <section className="boot" role="alert">
        <h1>页面暂时遇到了问题</h1>
        <p>已经保存的数据仍在本机数据库中，请刷新后重试。</p>
        <button className="button dark" onClick={() => location.reload()}>
          重新打开
        </button>
      </section>
    ) : (
      this.props.children
    );
  }
}
