import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, type LinkProps } from 'react-router-dom';

// The hash router owns idx. Remember only paths seen in this app, never query strings or form state.
const Paths = createContext<Map<number, string> | null>(null);

export function PageBackScope({ children }: { children: ReactNode }) {
  const paths = useRef(new Map<number, string>());
  const location = useLocation();
  useLayoutEffect(() => {
    const index = window.history.state?.idx;
    if (!Number.isInteger(index)) return;
    paths.current.delete(index);
    paths.current.set(index, location.pathname);
    if (paths.current.size > 100) paths.current.delete(paths.current.keys().next().value!);
  }, [location]);
  return <Paths.Provider value={paths.current}>{children}</Paths.Provider>;
}

export function usePageBack(target: string, fixedParent = false) {
  const paths = useContext(Paths);
  const { pathname, key } = useLocation();
  const navigate = useNavigate();
  return () => {
    // A save can finish after the user already left its editor.
    if (window.history.state?.key && window.history.state.key !== key) return;
    const index = window.history.state?.idx;
    if (Number.isInteger(index) && index > 0) {
      // A page arrow leaves the page. Browser Back still visits each filter or folder.
      let previous = index - 1;
      while (previous >= 0 && paths?.get(previous) === pathname) previous--;
      if (previous >= 0 && (!fixedParent || paths?.get(previous) === target.split('?')[0])) {
        navigate(previous - index);
        return;
      }
    }
    navigate(target, { replace: true });
  };
}

export function PageBackLink({
  to,
  fixedParent,
  onClick,
  ...props
}: Omit<LinkProps, 'to'> & { to: string; fixedParent?: boolean }) {
  const back = usePageBack(to, fixedParent);
  return (
    <Link
      {...props}
      to={to}
      replace
      onClick={(event) => {
        onClick?.(event);
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        event.preventDefault();
        back();
      }}
    />
  );
}
