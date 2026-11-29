package base
{
    public final class StrongTestUserState
    {
        public var canWalk:Boolean = true;
        public function getFlagByName(name:String):Boolean { return canWalk; }
    }
}
